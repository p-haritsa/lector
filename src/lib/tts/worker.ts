/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web';
import createPiperPhonemize from '../../vendor/piper_phonemize.js';

/**
 * Synthesis worker: espeak-ng phonemisation (WASM) + Piper VITS inference (ONNX).
 * Everything runs locally; nothing here touches the network except loading the
 * two WASM bundles that ship with the app.
 */

// The app must run at any path: a web root, a project sub-path such as
// /lector/ on GitHub Pages, or a sandboxed frame. The worker file sits at a
// different depth in a dev server than in a build, so its own URL is not a
// reliable anchor — the main thread sends the document base instead.
let appBase = new URL('./', self.location.href).href;
const piperBase = () => new URL('piper/', appBase).href;
const ortBase = () => new URL('ort/', appBase).href;

let factory: typeof createPiperPhonemize | null = null;
let session: ort.InferenceSession | null = null;
let voiceId = '';
let cfg: PiperConfig | null = null;
let cancelled = new Set<string>();

interface PiperConfig {
  audio: { sample_rate: number };
  espeak: { voice: string };
  inference: { noise_scale: number; length_scale: number; noise_w: number };
  speaker_id_map?: Record<string, number>;
  num_speakers?: number;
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
async function phonemise(texts: string[], espeakVoice: string): Promise<number[][]> {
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
    '-l', espeakVoice,
    '--input', JSON.stringify(texts.map((text) => ({ text }))),
    '--espeak_data', '/espeak-ng-data',
  ]);

  const parsed = lines.map((l) => {
    try { return JSON.parse(l) as { phoneme_ids: number[]; text?: string }; }
    catch { return null; }
  }).filter((x): x is { phoneme_ids: number[]; text?: string } => !!x && Array.isArray(x.phoneme_ids));

  if (parsed.length === texts.length) return parsed.map((p) => p.phoneme_ids);

  // Defensive: re-align by echoed text if the counts ever disagree.
  const byText = new Map<string, number[]>();
  for (const p of parsed) if (p.text) byText.set(p.text.trim(), p.phoneme_ids);
  return texts.map((t) => byText.get(t.trim()) ?? parsed.shift()?.phoneme_ids ?? []);
}

async function setVoice(id: string, model: ArrayBuffer, config: PiperConfig, threads: number) {
  if (voiceId === id && session) return;
  session?.release?.();
  ort.env.wasm.wasmPaths = ortBase();
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.proxy = false;
  ort.env.logLevel = 'error';
  session = await ort.InferenceSession.create(model, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  voiceId = id;
  cfg = config;
}

async function synthOne(ids: number[], lengthScale: number): Promise<Float32Array> {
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
  const data = res[session.outputNames[0]].data as Float32Array;
  return new Float32Array(data);
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data;
  try {
    if (msg.base) appBase = msg.base as string;
    if (msg.type === 'setVoice') {
      await setVoice(msg.voiceId, msg.model, msg.config, msg.threads);
      self.postMessage({ type: 'voiceReady', id: msg.id, sampleRate: msg.config.audio.sample_rate });
      return;
    }

    if (msg.type === 'cancel') { cancelled.add(msg.jobId); return; }

    if (msg.type === 'render') {
      const { jobId, items, lengthScale } = msg as {
        jobId: string;
        items: Array<{ index: number; text: string }>;
        lengthScale: number;
      };
      if (!cfg) throw new Error('voice not loaded');
      const t0 = performance.now();
      const ids = await phonemise(items.map((i) => i.text), cfg.espeak.voice);
      const phonemiseMs = performance.now() - t0;

      for (let k = 0; k < items.length; k++) {
        if (cancelled.has(jobId)) break;
        if (!ids[k]?.length) {
          self.postMessage({ type: 'chunk', jobId, index: items[k].index, empty: true });
          continue;
        }
        const t1 = performance.now();
        const pcm = await synthOne(ids[k], lengthScale);
        self.postMessage(
          {
            type: 'chunk', jobId, index: items[k].index, pcm,
            sampleRate: cfg.audio.sample_rate,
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
