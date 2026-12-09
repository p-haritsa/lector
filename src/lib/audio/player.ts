import { db, aKey } from '../db';
import { concatWavs } from './wav';
import { engine } from '../tts/engine';

/**
 * Plays cached sentence audio through a single <audio> element.
 *
 * Sentences are concatenated into ~45 s segments: few enough source swaps that
 * playback survives a locked phone screen, while the per-sentence offsets still
 * give exact highlighting and seeking.
 */

const TARGET_SEGMENT_SEC = 45;
const MAX_SEGMENT_SENTENCES = 60;

export interface PlayerState {
  playing: boolean;
  waiting: boolean;
  sentence: number;
  /** seconds into the current sentence */
  within: number;
  rate: number;
}

type Listener = (s: PlayerState) => void;

interface Segment {
  start: number;
  indices: number[];
  offsets: number[];
  duration: number;
  url: string;
}

export class Player {
  readonly audio: HTMLAudioElement;
  private bookId = '';
  private voiceId = '';
  private total = 0;
  private seg: Segment | null = null;
  private listeners = new Set<Listener>();
  private aheadHook: ((from: number) => void) | null = null;
  private unsubChunk: (() => void) | null = null;
  private waitTimer: number | null = null;
  private stopAt = Infinity;

  state: PlayerState = { playing: false, waiting: false, sentence: 0, within: 0, rate: 1 };

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'auto';
    // A real element in the document is more reliable than a detached one:
    // Android keeps it playing with the screen off and routes media keys to it.
    this.audio.setAttribute('data-lector', 'player');
    this.audio.style.display = 'none';
    if (typeof document !== 'undefined') {
      const add = () => document.body?.appendChild(this.audio);
      if (document.body) add();
      else document.addEventListener('DOMContentLoaded', add, { once: true });
    }
    this.audio.addEventListener('timeupdate', () => this.onTime());
    this.audio.addEventListener('ended', () => void this.onEnded());
    this.audio.addEventListener('play', () => this.patch({ playing: true }));
    this.audio.addEventListener('pause', () => this.patch({ playing: false }));
    this.audio.addEventListener('error', () => this.patch({ playing: false }));
  }

  on(fn: Listener) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  private patch(p: Partial<PlayerState>) {
    this.state = { ...this.state, ...p };
    for (const l of this.listeners) l(this.state);
  }

  attach(bookId: string, voiceId: string, total: number, onNeedAhead: (from: number) => void) {
    if (this.bookId !== bookId || this.voiceId !== voiceId) this.reset();
    this.bookId = bookId;
    this.voiceId = voiceId;
    this.total = total;
    this.aheadHook = onNeedAhead;
  }

  reset() {
    this.audio.pause();
    if (this.seg) URL.revokeObjectURL(this.seg.url);
    this.seg = null;
    this.audio.removeAttribute('src');
    this.clearWait();
    this.patch({ playing: false, waiting: false, within: 0 });
  }

  setRate(rate: number) {
    this.audio.playbackRate = rate;
    this.patch({ rate });
  }

  /** Restrict playback to a sentence range (used for 'play this chapter'). */
  setBounds(stopAt: number) { this.stopAt = stopAt; }

  private clearWait() {
    if (this.waitTimer !== null) { clearTimeout(this.waitTimer); this.waitTimer = null; }
    this.unsubChunk?.();
    this.unsubChunk = null;
  }

  /** Build a segment beginning at `start`, using only already-cached audio. */
  private async buildSegment(start: number): Promise<Segment | null> {
    const d = await db();
    const blobs: Blob[] = [];
    const indices: number[] = [];
    let secs = 0;
    for (let i = start; i < Math.min(this.total, this.stopAt); i++) {
      const row = await d.get('audio', aKey(this.bookId, this.voiceId, i));
      if (!row) break;
      blobs.push(row.wav);
      indices.push(i);
      secs += row.duration;
      if (secs >= TARGET_SEGMENT_SEC || indices.length >= MAX_SEGMENT_SENTENCES) break;
    }
    if (!blobs.length) return null;
    const { blob, offsets, duration } = await concatWavs(blobs);
    return { start, indices, offsets, duration, url: URL.createObjectURL(blob) };
  }

  private async loadSegment(start: number): Promise<boolean> {
    const seg = await this.buildSegment(start);
    if (!seg) return false;
    if (this.seg) URL.revokeObjectURL(this.seg.url);
    this.seg = seg;
    this.audio.src = seg.url;
    this.audio.playbackRate = this.state.rate;
    this.patch({ sentence: start, within: 0, waiting: false });
    this.aheadHook?.(seg.indices[seg.indices.length - 1] + 1);
    return true;
  }

  /** Wait until sentence `index` has been rendered, then continue. */
  private waitForSentence(index: number) {
    this.clearWait();
    this.patch({ waiting: true });
    this.aheadHook?.(index);
    const tryStart = async () => {
      if (await this.loadSegment(index)) {
        this.clearWait();
        if (this.state.playing || this.wantPlay) await this.audio.play().catch(() => {});
      } else {
        this.waitTimer = self.setTimeout(tryStart, 700);
      }
    };
    this.unsubChunk = engine.on('chunk', (i) => { if (i === index) void tryStart(); });
    this.waitTimer = self.setTimeout(tryStart, 700);
  }

  private wantPlay = false;

  async playFrom(index: number) {
    this.wantPlay = true;
    const inCurrent = this.seg?.indices.indexOf(index) ?? -1;
    if (this.seg && inCurrent >= 0) {
      this.audio.currentTime = this.seg.offsets[inCurrent];
      await this.audio.play().catch(() => {});
      return;
    }
    this.clearWait();
    if (await this.loadSegment(index)) {
      await this.audio.play().catch(() => {});
    } else {
      this.waitForSentence(index);
    }
  }

  async resume() {
    this.wantPlay = true;
    if (!this.seg) return this.playFrom(this.state.sentence);
    await this.audio.play().catch(() => {});
  }

  pause() {
    this.wantPlay = false;
    this.audio.pause();
    this.clearWait();
    this.patch({ waiting: false });
  }

  /**
   * Waiting counts as busy. While a sentence is still being synthesised
   * `playing` is false, so this used to fall through to resume(), which just
   * started the same wait again — there was no way to stop a pending play.
   */
  toggle() {
    if (this.state.playing || this.state.waiting) {
      this.pause();
      return Promise.resolve();
    }
    return this.resume();
  }

  async skipSentences(n: number) {
    const next = Math.max(0, Math.min(this.total - 1, this.state.sentence + n));
    await this.playFrom(next);
  }

  /** Seek by seconds within the current segment, spilling over to neighbours. */
  async skipSeconds(sec: number) {
    if (!this.seg) return;
    const t = this.audio.currentTime + sec;
    if (t >= 0 && t <= this.seg.duration) { this.audio.currentTime = t; this.onTime(); return; }
    const perSentence = this.seg.duration / Math.max(1, this.seg.indices.length);
    await this.skipSentences(Math.round(sec / Math.max(1, perSentence)));
  }

  private onTime() {
    const seg = this.seg;
    if (!seg) return;
    const t = this.audio.currentTime;
    let k = 0;
    while (k + 1 < seg.offsets.length && seg.offsets[k + 1] <= t) k++;
    const sentence = seg.indices[k];
    const within = t - seg.offsets[k];
    if (sentence !== this.state.sentence || Math.abs(within - this.state.within) > 0.2) {
      this.patch({ sentence, within });
    }
  }

  private async onEnded() {
    const seg = this.seg;
    if (!seg) return;
    const next = seg.indices[seg.indices.length - 1] + 1;
    if (next >= Math.min(this.total, this.stopAt)) {
      this.wantPlay = false;
      this.patch({ playing: false, sentence: next - 1 });
      return;
    }
    if (await this.loadSegment(next)) {
      await this.audio.play().catch(() => {});
    } else {
      this.waitForSentence(next);
    }
  }

  /** Lock-screen / notification controls. */
  bindMediaSession(meta: { title: string; artist: string; artwork?: string }, handlers: {
    next: () => void; prev: () => void; seek: (d: number) => void;
  }) {
    const ms = navigator.mediaSession;
    if (!ms) return;
    ms.metadata = new MediaMetadata({
      title: meta.title,
      artist: meta.artist || 'Lector',
      album: 'Audiobook',
      artwork: meta.artwork ? [{ src: meta.artwork, sizes: '512x512', type: 'image/png' }] : [],
    });
    const set = (a: MediaSessionAction, fn: () => void) => {
      try { ms.setActionHandler(a, fn); } catch { /* unsupported action */ }
    };
    set('play', () => void this.resume());
    set('pause', () => this.pause());
    set('nexttrack', handlers.next);
    set('previoustrack', handlers.prev);
    set('seekforward', () => handlers.seek(30));
    set('seekbackward', () => handlers.seek(-15));
  }
}

export const player = new Player();
