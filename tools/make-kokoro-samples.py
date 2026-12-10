#!/usr/bin/env python3
"""
Pre-render a short clip for every Kokoro voice, so the Voices tab can audition
all of them before the 156 MB model is downloaded at all.

Run from the repo root with the model and voice .bin files in a working dir:

    python3 tools/make-kokoro-samples.py <workdir> public/samples

<workdir> must hold model_q8f16.onnx and <voice>.bin for each voice wanted.
The model must match KOKORO_MODEL in kokoro.ts, or the previews will not be
what the app actually produces.
Needs: pip install onnxruntime numpy soundfile phonemizer-fork espeakng-loader
and ffmpeg on PATH for the mp3 encode.
"""
import json, os, re, subprocess, sys, tempfile

import numpy as np
import onnxruntime as ort
import soundfile as sf
import espeakng_loader
from phonemizer.backend import EspeakBackend
from phonemizer.backend.espeak.wrapper import EspeakWrapper

EspeakWrapper.set_library(espeakng_loader.get_library_path())
EspeakWrapper.set_data_path(espeakng_loader.get_data_path())

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# One line per language, so each sample is in the language the voice speaks.
LINES = {
    'en-us': 'This is how I will read your books, one sentence at a time.',
    'en-gb-x-rp': 'This is how I will read your books, one sentence at a time.',
    'es': 'Asi leere tus libros, una frase a la vez.',
    'fr-fr': 'Voila comment je lirai vos livres, une phrase a la fois.',
    'it': 'Leggero i tuoi libri cosi, una frase alla volta.',
    'pt-br': 'E assim que vou ler os seus livros, uma frase por vez.',
    'hi': 'मैं आपकी किताबें इस तरह पढ़ूंगा, एक वाक्य एक बार में।',
    'ja': '私はこのようにあなたの本を一文ずつ読みます。',
    'cmn': '我会这样一句一句地读你的书。',
}


def load_catalogue():
    """Read the voice list straight out of the TypeScript, so they cannot drift."""
    src = open(os.path.join(ROOT, 'src/lib/tts/kokoro.ts'), encoding='utf-8').read()
    body = src.split('KOKORO_VOICES: KokoroVoice[] = [', 1)[1].split('\n];', 1)[0]
    return [json.loads(m.group(0)) for m in re.finditer(r'\{.*\}', body)]


def main():
    if len(sys.argv) < 3:
        sys.exit(__doc__)
    workdir, outdir = sys.argv[1], sys.argv[2]
    os.makedirs(outdir, exist_ok=True)

    vocab = None
    tok = os.path.join(workdir, 'tokenizer.json')
    if os.path.exists(tok):
        vocab = json.load(open(tok))['model']['vocab']
    else:
        sys.exit('tokenizer.json not found in %s' % workdir)

    so = ort.SessionOptions()
    so.intra_op_num_threads = os.cpu_count() or 4
    sess = ort.InferenceSession(os.path.join(workdir, 'model_q8f16.onnx'), so,
                                providers=['CPUExecutionProvider'])
    backends = {}
    made, skipped = 0, []

    for v in load_catalogue():
        binp = os.path.join(workdir, v['id'] + '.bin')
        if not os.path.exists(binp):
            skipped.append((v['id'], 'no .bin'))
            continue
        lang = v['espeak']
        if lang not in backends:
            backends[lang] = EspeakBackend(lang, preserve_punctuation=True, with_stress=True)
        ph = backends[lang].phonemize([LINES[lang]])[0]
        toks = [vocab[c] for c in ph if c in vocab]
        ids = [0] + toks + [0]
        # One style row per phoneme count: n phonemes use row n - 1.
        style = np.fromfile(binp, dtype=np.float32).reshape(510, 1, 256)[min(len(toks), 510) - 1]
        wav = sess.run(None, {
            'input_ids': np.array([ids], dtype=np.int64),
            'style': style.astype(np.float32),
            'speed': np.array([1.0], dtype=np.float32),
        })[0][0]

        # Refuse a bad clip rather than ship one no one can hear: the fp16
        # build returned all zeros for some inputs, and seven samples went out
        # as full-scale noise before this was checked.
        peak = float(np.max(np.abs(wav))) if len(wav) else 0.0
        if not np.isfinite(wav).all():
            sys.exit('%s: model returned a non-finite sample' % v['id'])
        if peak < 1e-4:
            sys.exit('%s: model returned silence' % v['id'])
        # Match the app: scale down only when it would clip.
        if peak > 1.0:
            wav = wav * (0.99 / peak)

        # Trim the padding silence Kokoro leaves at both ends.
        nz = np.nonzero(np.abs(wav) > 0.005)[0]
        if len(nz):
            wav = wav[max(0, nz[0] - 240):min(len(wav), nz[-1] + 240)]

        with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as tmp:
            sf.write(tmp.name, wav, 24000)
            dest = os.path.join(outdir, v['id'] + '.mp3')
            subprocess.run(
                ['ffmpeg', '-y', '-loglevel', 'error', '-i', tmp.name,
                 '-codec:a', 'libmp3lame', '-b:a', '48k', '-ac', '1', dest],
                check=True)
            os.unlink(tmp.name)
        made += 1
        print('%-14s %5.2fs  %6.1f KB  peak %.2f' % (v['id'], len(wav) / 24000,
                                                     os.path.getsize(dest) / 1024, peak))

    total = sum(os.path.getsize(os.path.join(outdir, f))
                for f in os.listdir(outdir) if f.endswith('.mp3'))
    print('\n%d samples, %.1f KB total' % (made, total / 1024))
    for vid, why in skipped:
        print('skipped %s: %s' % (vid, why))


if __name__ == '__main__':
    main()
