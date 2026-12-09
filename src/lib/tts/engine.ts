import TtsWorker from './worker?worker';
import { db, aKey, type StoredVoice } from '../db';
import { encodeWav } from '../audio/wav';
import { VOICES, VOICE_BASE, voiceById } from './voices';

export interface RenderStats { rendered: number; ms: number; audioSec: number; }

type Events = {
  chunk: (index: number) => void;
  jobDone: () => void;
  error: (message: string) => void;
  stats: (s: RenderStats) => void;
};

/** Threads need a cross-origin-isolated page; fall back to one thread if not. */
export function threadCount(pref = 0): number {
  const cores = navigator.hardwareConcurrency || 2;
  if (!self.crossOriginIsolated) return 1;
  const want = pref > 0 ? pref : Math.min(4, Math.max(1, cores - 1));
  return Math.max(1, Math.min(want, cores));
}

class Engine {
  private worker: Worker | null = null;
  private booted: Promise<void> | null = null;
  private listeners: { [K in keyof Events]: Set<Events[K]> } = {
    chunk: new Set(), jobDone: new Set(), error: new Set(), stats: new Set(),
  };
  private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private seq = 0;
  private jobSeq = 0;
  private activeJob: string | null = null;
  private queue: Array<() => Promise<void>> = [];
  private draining = false;

  loadedVoice = '';
  sampleRate = 22050;
  stats: RenderStats = { rendered: 0, ms: 0, audioSec: 0 };

  on<K extends keyof Events>(k: K, fn: Events[K]) {
    this.listeners[k].add(fn);
    return () => this.listeners[k].delete(fn);
  }
  private emit<K extends keyof Events>(k: K, ...a: Parameters<Events[K]>) {
    for (const fn of this.listeners[k]) (fn as (...x: unknown[]) => void)(...a);
  }

  private boot(): Promise<void> {
    if (this.booted) return this.booted;
    this.booted = new Promise<void>((resolve, reject) => {
      const w = new TtsWorker();
      this.worker = w;
      const onFirst = (ev: MessageEvent) => {
        if (ev.data?.type === 'ready') { w.removeEventListener('message', onFirst); resolve(); }
      };
      w.addEventListener('message', onFirst);
      w.addEventListener('error', (e) => reject(new Error(e.message || 'worker failed')));
      w.addEventListener('message', (ev: MessageEvent) => this.onMessage(ev.data));
      setTimeout(() => reject(new Error('synthesis worker did not start')), 30000);
    });
    return this.booted;
  }

  private onMessage(msg: Record<string, unknown>) {
    const type = msg.type as string;
    if (type === 'voiceReady') {
      this.sampleRate = msg.sampleRate as number;
      this.pending.get(msg.id as string)?.resolve(msg);
      this.pending.delete(msg.id as string);
    } else if (type === 'error') {
      const id = msg.id as string | undefined;
      if (id && this.pending.has(id)) {
        this.pending.get(id)!.reject(new Error(msg.message as string));
        this.pending.delete(id);
      } else {
        this.emit('error', msg.message as string);
      }
      if (msg.jobId) this.finishJob(msg.jobId as string);
    } else if (type === 'chunk') {
      void this.storeChunk(msg);
    } else if (type === 'jobDone') {
      this.finishJob(msg.jobId as string);
    }
  }

  private jobResolvers = new Map<string, () => void>();
  private finishJob(jobId: string) {
    this.jobResolvers.get(jobId)?.();
    this.jobResolvers.delete(jobId);
    if (this.activeJob === jobId) this.activeJob = null;
    this.emit('jobDone');
  }

  private chunkMeta = new Map<string, { bookId: string; voiceId: string }>();

  private async storeChunk(msg: Record<string, unknown>) {
    const jobId = msg.jobId as string;
    const meta = this.chunkMeta.get(jobId);
    if (!meta) return;
    const index = msg.index as number;
    if (msg.empty) { this.emit('chunk', index); return; }
    const pcm = msg.pcm as Float32Array;
    const sr = msg.sampleRate as number;
    const buf = encodeWav(pcm, sr);
    const duration = pcm.length / sr;
    const d = await db();
    await d.put('audio', {
      key: aKey(meta.bookId, meta.voiceId, index),
      bookId: meta.bookId,
      voiceId: meta.voiceId,
      index,
      wav: new Blob([buf], { type: 'audio/wav' }),
      duration,
      bytes: buf.byteLength,
    });
    this.stats = {
      rendered: this.stats.rendered + 1,
      ms: this.stats.ms + ((msg.ms as number) ?? 0),
      audioSec: this.stats.audioSec + duration,
    };
    this.emit('stats', this.stats);
    this.emit('chunk', index);
  }

  // ---- voices -------------------------------------------------------------

  async storedVoices(): Promise<StoredVoice[]> {
    const d = await db();
    return d.getAll('voices');
  }

  async hasVoice(id: string) {
    const d = await db();
    return !!(await d.getKey('voices', id));
  }

  async deleteVoice(id: string) {
    const d = await db();
    await d.delete('voices', id);
    if (this.loadedVoice === id) this.loadedVoice = '';
  }

  /** Download a voice from the Piper index. This is the only network call the app makes. */
  async downloadVoice(id: string, onProgress?: (loaded: number, total: number) => void) {
    const info = voiceById(id);
    if (!info) throw new Error(`Unknown voice: ${id}`);
    const base = `${VOICE_BASE}/${info.path}/${id}`;
    const cfg = await fetch(`${base}.onnx.json`).then((r) => {
      if (!r.ok) throw new Error(`Voice config download failed (${r.status})`);
      return r.json();
    });
    const res = await fetch(`${base}.onnx`);
    if (!res.ok || !res.body) throw new Error(`Voice download failed (${res.status})`);
    const total = Number(res.headers.get('content-length')) || info.bytes;
    const reader = res.body.getReader();
    const parts: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      loaded += value.byteLength;
      onProgress?.(loaded, total);
    }
    const model = new Uint8Array(loaded);
    let off = 0;
    for (const p of parts) { model.set(p, off); off += p.byteLength; }
    await this.importVoice(id, model.buffer, cfg, info.name, `${info.langName} (${info.country})`, info.quality);
  }

  /** Store a voice from local files – lets the app work with no network at all. */
  async importVoice(
    id: string, model: ArrayBuffer, config: unknown,
    name = id, language = '', quality = '',
  ) {
    const d = await db();
    await d.put('voices', {
      id, name, language, quality, bytes: model.byteLength,
      model, config, addedAt: Date.now(),
    });
  }

  async useVoice(id: string, threadsPref = 0) {
    if (this.loadedVoice === id) return;
    await this.boot();
    const d = await db();
    const v = await d.get('voices', id);
    if (!v) throw new Error(`Voice "${id}" is not downloaded yet`);
    const msgId = `v${++this.seq}`;
    const model = v.model.slice(0); // worker takes ownership of the copy
    await new Promise((resolve, reject) => {
      this.pending.set(msgId, { resolve, reject });
      this.worker!.postMessage(
        {
          type: 'setVoice', id: msgId, voiceId: id, model, config: v.config,
          threads: threadCount(threadsPref),
          // where the app is served from; the worker resolves its WASM against it
          base: new URL('./', document.baseURI).href,
        },
        [model],
      );
    });
    this.loadedVoice = id;
  }

  // ---- rendering ----------------------------------------------------------

  /** Which of `indices` already have cached audio. */
  async cached(bookId: string, voiceId: string, indices: number[]): Promise<Set<number>> {
    const d = await db();
    const have = new Set<number>();
    await Promise.all(indices.map(async (i) => {
      if (await d.getKey('audio', aKey(bookId, voiceId, i))) have.add(i);
    }));
    return have;
  }

  /**
   * Render the given sentences, skipping anything already cached.
   * Jobs run one at a time, newest first, so the playhead always wins.
   */
  async render(
    bookId: string, voiceId: string,
    items: Array<{ index: number; text: string }>,
    lengthScale = 1,
  ): Promise<void> {
    if (!items.length) return;
    await this.useVoice(voiceId);
    const have = await this.cached(bookId, voiceId, items.map((i) => i.index));
    const todo = items.filter((i) => !have.has(i.index));
    if (!todo.length) return;

    const jobId = `j${++this.jobSeq}`;
    this.chunkMeta.set(jobId, { bookId, voiceId });
    this.activeJob = jobId;
    return new Promise<void>((resolve) => {
      this.jobResolvers.set(jobId, () => { this.chunkMeta.delete(jobId); resolve(); });
      this.worker!.postMessage({ type: 'render', jobId, items: todo, lengthScale });
    });
  }

  /** Serialise render requests; later requests queue behind the running one. */
  enqueue(fn: () => Promise<void>) {
    this.queue.push(fn);
    void this.drain();
  }

  private async drain() {
    if (this.draining) return;
    this.draining = true;
    while (this.queue.length) {
      const fn = this.queue.shift()!;
      try { await fn(); } catch (e) { this.emit('error', String((e as Error).message ?? e)); }
    }
    this.draining = false;
  }

  cancel() {
    this.queue.length = 0;
    if (this.activeJob && this.worker) {
      this.worker.postMessage({ type: 'cancel', jobId: this.activeJob });
    }
  }

  get busy() { return this.draining || !!this.activeJob; }
}

export const engine = new Engine();
export { VOICES };
