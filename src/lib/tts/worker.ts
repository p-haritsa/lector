/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web';
import createPiperPhonemize from '../../vendor/piper_phonemize.js';
import {
  KOKORO_MAX_TOKENS, KOKORO_SPLIT_TOKENS, KOKORO_STYLE_DIM, KOKORO_STYLE_ROWS,
  KOKORO_VOCAB,
} from './kokoro';

/**
 * Synthesis worker. espeak-ng phonemisation (WASM) feeds one of two neural
 * engines, both ONNX, both running entirely on this device:
 *
 *   kokoro - Kokoro-82M. One model, 54 voices picked by a style vector.
 *            Clearly more natural; roughly ten times the work per second.
 *   piper  - Piper VITS. One model per voice. Plainer, but very fast, so it
 *            stays as the engine that can out-run playback on a weak device.
 *
 * Nothing here touches the network except loading the WASM that ships with the app.
 */

// The app must run at any path: a web root, a project sub-path such as
// /lector/ on GitHub Pages, or a sandboxed frame. The worker file sits at a
// different depth in a dev server than in a build, so its own URL is not a
// reliable anchor — the main thread sends the document base instead.
let appBase = new URL('./', self.location.href).href;
const piperBase = () => new URL('piper/', appBase).href;
const ortBase = () => new URL('ort/', appBase).href;

type EngineKind = 'piper' | 'kokoro';

let factory: typeof createPiperPhonemize | null = null;
let session: ort.InferenceSession | null = null;
let engineKind: EngineKind = 'piper';
let voiceId = '';
/** Which model the live session was built from, so it can be reused. */
let loadedModelId = '';
/** Which ONNX backend got used, reported back for the UI. */
let backend: 'wasm' | 'webgpu' = 'wasm';
let cfg: PiperConfig | null = null;
/** Kokoro: 510 style rows of 256 floats, chosen by token count. */
let style: Float32Array | null = null;
let espeakVoice = 'en-us';
let outRate = 22050;
const cancelled = new Set<string>();

interface PiperConfig {
  audio: { sample_rate: number };
  espeak: { voice: string };
  inference: { noise_scale: number; length_scale: number; noise_w: number };
  speaker_id_map?: Record<string, number>;
  num_speakers?: number;
}

interface Phonemised {
  /** Piper token ids, straight from the phonemiser's own map. */
  ids: number[];
  /** Raw espeak-ng IPA, which is what Kokoro's vocabulary is keyed on. */
  phonemes: string[];
}

/** The emscripten bundle is imported as a module: no eval, so a strict CSP is fine. */
async function getFactory() {
  factory ??= createPiperPhonemize;
  return factory;
}

/**
 * Phonemise a batch. piper_phonemize echoes the input text on every output
 * line, which is what lets us keep a strict 1:1 sentence -> audio mapping.
 */
async function phonemise(texts: string[], voice: string): Promise<Phonemised[]> {
  const f = await getFactory();
  const lines: string[] = [];
  const base = piperBase();
  const mod = await f({
    print: (l: string) => lines.push(l),
    printErr: () => {},
    // Some static hosts (and the artifact host) only serve known file
    // extensions, so the espeak-ng data blob ships as .data.wasm. Emscripten
    // still asks for the original name; map it here. Only the bytes matter —
    // the loader reads it as an ArrayBuffer, not as a WebAssembly module.
    locateFile: (p: string) => base + (p.endsWith('.data') ? `${p}.wasm` : p),
  });
  mod.callMain([
    '-l', voice,
    '--input', JSON.stringify(texts.map((text) => ({ text }))),
    '--espeak_data', '/espeak-ng-data',
  ]);

  type Row = { phoneme_ids?: number[]; phonemes?: string[]; text?: string };
  const parsed = lines.map((l) => {
    try { return JSON.parse(l) as Row; } catch { return null; }
  }).filter((x): x is Row => !!x && Array.isArray(x.phoneme_ids));

  const take = (r: Row): Phonemised => ({ ids: r.phoneme_ids ?? [], phonemes: r.phonemes ?? [] });
  if (parsed.length === texts.length) return parsed.map(take);

  // Defensive: re-align by echoed text if the counts ever disagree.
  const byText = new Map<string, Phonemised>();
  for (const p of parsed) if (p.text) byText.set(p.text.trim(), take(p));
  const spare = parsed.slice();
  return texts.map((t) => byText.get(t.trim()) ?? take(spare.shift() ?? {}));
}

// ---- Kokoro -----------------------------------------------------------------

/**
 * Split phonemes so no piece exceeds the token budget, preferring a break at
 * punctuation, then at a word gap. The style matrix only has 510 rows, and the
 * model card warns voices rush past ~400 tokens, so we aim well under both.
 */
function splitPhonemes(phonemes: string[]): string[][] {
  if (phonemes.length + 2 <= KOKORO_SPLIT_TOKENS) return [phonemes];
  const out: string[][] = [];
  let rest = phonemes;
  while (rest.length + 2 > KOKORO_SPLIT_TOKENS) {
    const limit = Math.min(rest.length - 1, KOKORO_SPLIT_TOKENS - 2);
    // Look back from the limit for the cleanest break available.
    let cut = -1;
    for (let i = limit; i > limit * 0.5; i--) {
      if (/^[,;:—…]$/.test(rest[i])) { cut = i + 1; break; }
    }
    if (cut < 0) {
      for (let i = limit; i > limit * 0.5; i--) {
        if (rest[i] === ' ') { cut = i + 1; break; }
      }
    }
    if (cut < 0) cut = limit; // no break found: cut mid-word rather than overflow
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest.length) out.push(rest);
  return out;
}

function kokoroIds(phonemes: string[]): number[] {
  const ids: number[] = [0];
  for (const p of phonemes) {
    const t = KOKORO_VOCAB[p];
    if (t !== undefined) ids.push(t);
  }
  ids.push(0);
  return ids;
}

/**
 * Kokoro pads every clip with roughly 0.4s of near-silence at each end. Left in,
 * that becomes a dead gap between every sentence; trimmed, the reading flows.
 * A little margin is kept so plosives at the edges are not clipped.
 */
function trimSilence(pcm: Float32Array, sampleRate: number): Float32Array {
  const margin = Math.round(sampleRate * 0.012);
  const thresh = 0.005;
  let a = 0;
  let b = pcm.length - 1;
  while (a < b && Math.abs(pcm[a]) < thresh) a++;
  while (b > a && Math.abs(pcm[b]) < thresh) b--;
  if (b <= a) return pcm;
  a = Math.max(0, a - margin);
  b = Math.min(pcm.length - 1, b + margin);
  return a === 0 && b === pcm.length - 1 ? pcm : pcm.slice(a, b + 1);
}

async function synthKokoro(phonemes: string[], rate: number): Promise<Float32Array> {
  if (!session || !style) throw new Error('voice not loaded');
  const pieces = splitPhonemes(phonemes);
  const parts: Float32Array[] = [];
  for (const piece of pieces) {
    const ids = kokoroIds(piece);
    if (ids.length <= 2) continue;
    if (ids.length > KOKORO_MAX_TOKENS) throw new Error('phoneme chunk too long');
    // One style row per phoneme count, so n phonemes use row n - 1. The count
    // is of phonemes actually mapped, which is `ids` minus its two boundary
    // tokens — not the length of the input array.
    const n = ids.length - 2;
    const row = Math.min(n, KOKORO_STYLE_ROWS) - 1;
    const off = row * KOKORO_STYLE_DIM;
    const res = await session.run({
      input_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map((n) => BigInt(n))), [1, ids.length]),
      style: new ort.Tensor('float32', style.slice(off, off + KOKORO_STYLE_DIM), [1, KOKORO_STYLE_DIM]),
      // Playback rate is applied by the audio element, so synthesis stays at 1.
      speed: new ort.Tensor('float32', Float32Array.from([rate]), [1]),
    });
    const raw = new Float32Array(res[session.outputNames[0]].data as Float32Array);
    /**
     * Guard the output, because a bad one is INAUDIBLE rather than loud: the
     * fp16 build used to return all zeros for certain inputs, and that came
     * through as a clip of the right length with a correct header which every
     * check passed and no one could hear. Treat it as the failure it is.
     */
    let peak = 0;
    for (let i = 0; i < raw.length; i++) {
      const a = Math.abs(raw[i]);
      if (!Number.isFinite(a)) throw new Error('synthesis produced a non-finite sample');
      if (a > peak) peak = a;
    }
    if (peak < 1e-4) throw new Error('synthesis produced silence');
    // Kokoro can overshoot full scale (measured 1.03), which clips and buzzes
    // on the loudest syllable. Scale only when it would clip, so ordinary
    // sentences keep their level and do not pump between sentences.
    if (peak > 1) {
      const g = 0.99 / peak;
      for (let i = 0; i < raw.length; i++) raw[i] *= g;
    }
    parts.push(trimSilence(raw, outRate));
  }
  if (!parts.length) return new Float32Array(0);
  if (parts.length === 1) return parts[0];
  // Rejoin split pieces with a short breath so the seam is not audible.
  const gap = Math.round(outRate * 0.06);
  const total = parts.reduce((a, p) => a + p.length, 0) + gap * (parts.length - 1);
  const joined = new Float32Array(total);
  let at = 0;
  for (let i = 0; i < parts.length; i++) {
    joined.set(parts[i], at);
    at += parts[i].length + (i < parts.length - 1 ? gap : 0);
  }
  return joined;
}

// ---- Piper ------------------------------------------------------------------

async function synthPiper(ids: number[], lengthScale: number): Promise<Float32Array> {
  if (!session || !cfg) throw new Error('voice not loaded');
  const arr = BigInt64Array.from(ids.map((n) => BigInt(n)));
  const feeds: Record<string, ort.Tensor> = {
    input: new ort.Tensor('int64', arr, [1, arr.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(arr.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([
      cfg.inference.noise_scale,
      lengthScale,
      cfg.inference.noise_w,
    ]), [3]),
  };
  if (Object.keys(cfg.speaker_id_map ?? {}).length || (cfg.num_speakers ?? 1) > 1) {
    feeds.sid = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
  }
  const res = await session.run(feeds);
  return new Float32Array(res[session.outputNames[0]].data as Float32Array);
}

// ---- shared -----------------------------------------------------------------

interface SetVoiceMsg {
  voiceId: string;
  engine?: EngineKind;
  /** Identifies the loaded graph, so a model already in the worker is reused. */
  modelId: string;
  /** Omitted when `modelId` says the worker already holds the right model. */
  model?: ArrayBuffer;
  threads: number;
  /** Piper */
  config?: PiperConfig;
  /** Kokoro */
  style?: ArrayBuffer;
  espeak?: string;
  sampleRate?: number;
}

async function setVoice(m: SetVoiceMsg) {
  const kind = m.engine ?? 'piper';
  // Kokoro's 54 voices share one 156 MB graph, so changing voice is usually
  // just a new style vector and the main thread sends no model at all.
  const sameModel = !!session && loadedModelId === m.modelId;
  if (!sameModel && !m.model) throw new Error('model not supplied for ' + m.modelId);

  if (kind === 'kokoro') {
    // Switching Kokoro voices is just a new style vector: keep the session.
    if (!m.style) throw new Error('kokoro voice has no style vector');
    style = new Float32Array(m.style);
    espeakVoice = m.espeak ?? 'en-us';
    outRate = m.sampleRate ?? 24000;
    cfg = null;
  } else {
    if (!m.config) throw new Error('piper voice has no config');
    cfg = m.config;
    espeakVoice = m.config.espeak.voice;
    outRate = m.config.audio.sample_rate;
    style = null;
  }

  if (!sameModel) {
    session?.release?.();
    session = null;
    ort.env.wasm.wasmPaths = ortBase();
    ort.env.wasm.numThreads = m.threads;
    ort.env.wasm.proxy = false;
    ort.env.logLevel = 'error';

    /**
     * CPU only, deliberately.
     *
     * Kokoro is heavy enough that a GPU would help, and ONNX Runtime has a
     * WebGPU backend, but it is not usable here yet. Two findings, both tested:
     *
     *  - The default `onnxruntime-web` bundle does not register the WebGPU
     *    backend at all; it reports "[webgpu] backend not found". The
     *    `onnxruntime-web/webgpu` entry point does, but its WASM payload is
     *    20 MB rather than 11 MB.
     *  - With that entry point and a working GPU adapter, ORT 1.18 then fails
     *    with "requestAdapterInfo is not a function". That WebGPU method was
     *    removed from the standard, so this breaks on current Chrome rather
     *    than on anything unusual — a newer ONNX Runtime is needed, and its
     *    asset layout changed enough to be its own piece of work.
     *
     * So: WASM, which was measured at 0.92x realtime on four cores, and the
     * app reports the speed it actually achieves in Settings.
     */
    session = await ort.InferenceSession.create(m.model!, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    backend = 'wasm';
    loadedModelId = m.modelId;
  }
  engineKind = kind;
  voiceId = m.voiceId;
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data;
  try {
    if (msg.base) appBase = msg.base as string;

    if (msg.type === 'setVoice') {
      await setVoice(msg as SetVoiceMsg);
      self.postMessage({
        type: 'voiceReady', id: msg.id, sampleRate: outRate,
        backend, threads: msg.threads,
      });
      return;
    }

    if (msg.type === 'cancel') { cancelled.add(msg.jobId); return; }

    if (msg.type === 'render') {
      const { jobId, items, lengthScale } = msg as {
        jobId: string;
        items: Array<{ index: number; text: string }>;
        lengthScale: number;
      };
      if (!session) throw new Error('voice not loaded');
      const t0 = performance.now();
      const ph = await phonemise(items.map((i) => i.text), espeakVoice);
      const phonemiseMs = performance.now() - t0;

      for (let k = 0; k < items.length; k++) {
        if (cancelled.has(jobId)) break;
        const got = ph[k];
        const empty = engineKind === 'kokoro' ? !got?.phonemes.length : !got?.ids.length;
        if (empty) {
          self.postMessage({ type: 'chunk', jobId, index: items[k].index, empty: true });
          continue;
        }
        const t1 = performance.now();
        // Contain a bad sentence. synthKokoro throws rather than hand back
        // silence, and without this one throw would abandon the rest of the
        // batch: the skipped sentences would simply never exist, and playback
        // waiting on one of them would wait for good.
        let pcm: Float32Array;
        try {
          pcm = engineKind === 'kokoro'
            ? await synthKokoro(got.phonemes, 1)
            : await synthPiper(got.ids, lengthScale);
        } catch (e) {
          self.postMessage({
            type: 'error', jobId,
            message: `sentence ${items[k].index + 1} could not be synthesised: `
              + String((e as Error)?.message ?? e),
          });
          self.postMessage({ type: 'chunk', jobId, index: items[k].index, empty: true });
          continue;
        }
        if (!pcm.length) {
          self.postMessage({ type: 'chunk', jobId, index: items[k].index, empty: true });
          continue;
        }
        self.postMessage(
          {
            type: 'chunk', jobId, index: items[k].index, pcm,
            sampleRate: outRate,
            backend,
            ms: performance.now() - t1,
            phonemiseMs: k === 0 ? phonemiseMs : 0,
          },
          [pcm.buffer],
        );
      }
      cancelled.delete(jobId);
      self.postMessage({ type: 'jobDone', jobId });
      return;
    }
  } catch (e) {
    self.postMessage({ type: 'error', id: msg?.id, jobId: msg?.jobId, message: String((e as Error)?.message ?? e) });
  }
};

self.postMessage({ type: 'ready' });
