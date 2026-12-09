import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  audioStats, clearAudio, db, getSentences, sKey, aKey,
  type Book, type Sentence, type Settings,
} from '../lib/db';
import { engine } from '../lib/tts/engine';
import { player } from '../lib/audio/player';
import { concatWavs, fmtTime, fmtBytes } from '../lib/audio/wav';
import { voiceById, VOICES } from '../lib/tts/voices';
import { shortLabelFor } from '../lib/tts/label';
import {
  IcBack, IcList, IcPlay, IcPause, IcPrev, IcNext, IcBack15, IcFwd30,
  IcDownload, IcSpinner, IcTrash,
} from './icons';
import { canDownloadFiles } from '../lib/env';

/** A chapter marker is noise when the first sentence already *is* the title. */
const sameAsChapterTitle = (sentence: string, title?: string) => {
  if (!title) return false;
  const norm = (x: string) => x.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return norm(sentence) === norm(title);
};

/** How far ahead of the playhead to keep audio rendered. */
const AHEAD = 14;
const AHEAD_TRIGGER = 8;
// Small on purpose. A sentence you are waiting to hear jumps the queue, but
// the batch already in the worker still finishes first, so the batch size is
// the worst-case wait before playback resumes.
const BATCH = 4;

/** Rough wall-clock, for telling someone a 10-hour render is a 10-hour render. */
const fmtEta = (ms: number) => {
  const sec = Math.round(ms / 1000);
  if (sec < 90) return `${sec} s`;
  const min = Math.round(sec / 60);
  if (min < 90) return `${min} min`;
  const hr = min / 60;
  return hr < 10 ? `${hr.toFixed(1)} h` : `${Math.round(hr)} h`;
};

export function Reader(props: {
  book: Book;
  settings: Settings;
  patch: (p: Partial<Settings>) => Promise<void>;
  onClose: (updated: boolean) => void;
  onNeedVoice: () => void;
}) {
  const { book, settings } = props;
  const [sentences, setSentences] = useState<Sentence[] | null>(null);
  const [state, setState] = useState(player.state);
  const [cachedCount, setCachedCount] = useState(0);
  const [cached, setCached] = useState<Set<number>>(new Set());
  const [bytes, setBytes] = useState(0);
  const [duration, setDuration] = useState(0);
  const [drawer, setDrawer] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [bulk, setBulk] = useState<{ done: number; total: number } | null>(null);
  const [voiceId, setVoiceId] = useState('');
  /** Measured synthesis speed for the current voice on this device. */
  const [speed, setSpeed] = useState<{ factor: number; clips: number; msPer: number } | null>(null);
  const [speedHintOff, setSpeedHintOff] = useState(false);
  const [installedVoices, setInstalled] = useState<string[]>([]);
  const bodyRef = useRef<HTMLDivElement>(null);
  const curRef = useRef<HTMLElement | null>(null);
  const userScrolled = useRef(0);
  const requested = useRef<Set<number>>(new Set());

  const lengthScale = 1; // pacing handled by playbackRate so no re-render is needed

  // ---- load ----
  useEffect(() => {
    let alive = true;
    void (async () => {
      const [s, voices] = await Promise.all([getSentences(book.id), engine.storedVoices()]);
      if (!alive) return;
      setSentences(s);
      setInstalled(voices.map((v) => v.id));
      const want = settings.voiceId && voices.some((v) => v.id === settings.voiceId)
        ? settings.voiceId
        : voices[0]?.id ?? '';
      setVoiceId(want);
      if (!want) setError('No voice installed yet — add one from the Voices tab.');
    })();
    return () => { alive = false; };
  }, [book.id]);

  // ---- cache bookkeeping ----
  const refreshStats = useCallback(async () => {
    if (!voiceId) return;
    const st = await audioStats(book.id, voiceId);
    setCached(st.have);
    setCachedCount(st.count);
    setBytes(st.bytes);
    setDuration(st.duration);
  }, [book.id, voiceId]);

  useEffect(() => { void refreshStats(); }, [refreshStats]);

  useEffect(() => {
    let statsTimer: number | undefined;
    const offChunk = engine.on('chunk', (i) => {
      setCached((prev) => { const n = new Set(prev); n.add(i); return n; });
      setCachedCount((c) => c + 1);
      // Move the whole-book counter on every sentence. Per batch it sat at 0
      // for minutes on a long book and looked like nothing was happening; the
      // batch below still writes the authoritative figure afterwards.
      setBulk((b) => (b ? { ...b, done: Math.min(b.done + 1, b.total) } : b));
      // keep the "x audio / y MB" readout honest without hammering IndexedDB
      if (statsTimer === undefined) {
        statsTimer = self.setTimeout(() => { statsTimer = undefined; void refreshStats(); }, 2500);
      }
    });
    const offStats = engine.on('stats', (st) => {
      // Enough of a sample to be worth acting on, not a single slow first clip.
      setSpeed(st.rendered >= 6 && st.audioSec >= 15
        ? { factor: st.ms / 1000 / st.audioSec, clips: st.rendered,
            msPer: st.ms / st.rendered }
        : null);
    });
    const offErr = engine.on('error', (m) => setError(m));
    const offState = player.on(setState);
    return () => { clearTimeout(statsTimer); offChunk(); offStats(); offErr(); offState(); };
  }, [refreshStats]);

  // ---- render-ahead ----
  const ensureAhead = useCallback((from: number) => {
    if (!sentences || !voiceId) return;
    const start = Math.max(0, from);
    const items: Array<{ index: number; text: string }> = [];
    for (let i = start; i < Math.min(sentences.length, start + AHEAD); i++) {
      if (cached.has(i) || requested.current.has(i)) continue;
      requested.current.add(i);
      items.push({ index: i, text: sentences[i].text });
    }
    if (!items.length) return;
    engine.enqueue(async () => {
      setStatus('preparing audio…');
      try {
        await engine.render(book.id, voiceId, items, lengthScale);
      } finally {
        setStatus('');
      }
    }, { urgent: true });
  }, [sentences, voiceId, cached, book.id]);

  // attach player once we know the voice and have the text
  useEffect(() => {
    if (!sentences || !voiceId) return;
    setSpeed(null);
    setSpeedHintOff(false);
    player.attach(book.id, voiceId, sentences.length, (from) => ensureAhead(from));
    player.setRate(settings.rate);
    player.setBounds(Infinity);
    void engine.useVoice(voiceId, settings.threads).catch((e) => setError(String(e.message ?? e)));
    const startAt = Math.min(book.progress.sentence, sentences.length - 1);
    setState((s) => ({ ...s, sentence: startAt }));
    ensureAhead(startAt);
    return () => player.reset();
  }, [sentences, voiceId]);

  // keep the buffer ahead of the playhead
  useEffect(() => {
    if (!sentences) return;
    let missing = 0;
    for (let i = state.sentence; i < Math.min(sentences.length, state.sentence + AHEAD_TRIGGER); i++) {
      if (!cached.has(i)) missing++;
    }
    if (missing > 0) ensureAhead(state.sentence);
  }, [state.sentence, cached, sentences, ensureAhead]);

  // ---- persist progress ----
  useEffect(() => {
    const t = setTimeout(() => {
      void (async () => {
        const d = await db();
        const b = await d.get('books', book.id);
        if (b) await d.put('books', { ...b, progress: { sentence: state.sentence, offset: state.within }, renderedVoice: voiceId });
      })();
    }, 1500);
    return () => clearTimeout(t);
  }, [state.sentence, book.id, voiceId]);

  // ---- auto scroll ----
  useEffect(() => {
    if (!settings.autoScroll) return;
    if (Date.now() - userScrolled.current < 6000) return;
    curRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [state.sentence, settings.autoScroll]);

  // ---- media session ----
  useEffect(() => {
    if (!sentences) return;
    const ch = book.chapters[sentences[state.sentence]?.chapter ?? 0];
    player.bindMediaSession(
      { title: `${book.title}${ch ? ' — ' + ch.title : ''}`, artist: book.author },
      {
        next: () => void jumpChapter(1),
        prev: () => void jumpChapter(-1),
        seek: (d) => void player.skipSeconds(d),
      },
    );
  }, [sentences, state.sentence, book.title]);

  const chapterIdx = sentences ? sentences[state.sentence]?.chapter ?? 0 : 0;

  const jumpChapter = useCallback(async (dir: number) => {
    const next = Math.max(0, Math.min(book.chapters.length - 1, chapterIdx + dir));
    const target = dir < 0 && chapterIdx === next ? 0 : book.chapters[next].start;
    await player.playFrom(target);
  }, [chapterIdx, book.chapters]);

  // ---- bulk render ----
  const downloadAll = useCallback(async (from = 0, to = Infinity) => {
    if (!sentences || !voiceId) return;
    const end = Math.min(sentences.length, to);
    const todo: number[] = [];
    for (let i = from; i < end; i++) if (!cached.has(i)) todo.push(i);
    if (!todo.length) { setStatus('already fully rendered'); return; }

    // Say the number out loud before committing someone's evening to it.
    if (speed && speed.msPer * todo.length > 20 * 60 * 1000) {
      const eta = fmtEta(speed.msPer * todo.length);
      const ok = confirm(
        `Rendering ${todo.length.toLocaleString()} sentences with this voice will take about `
        + `${eta} on this device, and it has to stay open.\n\n`
        + 'A lightweight voice from the Voices tab is several times faster.\n\nStart anyway?');
      if (!ok) return;
    }

    setBulk({ done: 0, total: todo.length });
    let done = 0;
    for (let k = 0; k < todo.length; k += BATCH) {
      if (cancelBulk.current) break;
      const slice = todo.slice(k, k + BATCH).map((i) => ({ index: i, text: sentences[i].text }));
      // Queued, not called directly: this used to run alongside the playback
      // render, so two jobs raced for one worker and the sentence being waited
      // on could not get ahead of the book.
      await new Promise<void>((res, rej) => {
        engine.enqueue(() => engine.render(book.id, voiceId, slice, lengthScale)
          .then(res, rej));
      });
      done += slice.length;
      setBulk({ done, total: todo.length });
    }
    cancelBulk.current = false;
    setBulk(null);
    await refreshStats();
  }, [sentences, voiceId, cached, book.id, refreshStats, speed]);
  const cancelBulk = useRef(false);

  // ---- export ----
  const exportChapter = useCallback(async () => {
    if (!sentences) return;
    const ch = book.chapters[chapterIdx];
    const d = await db();
    const blobs: Blob[] = [];
    for (let i = ch.start; i < ch.end; i++) {
      const row = await d.get('audio', aKey(book.id, voiceId, i));
      if (row) blobs.push(row.wav);
    }
    if (!blobs.length) { setStatus('render this chapter first'); return; }
    const { blob } = await concatWavs(blobs);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const safe = `${book.title} - ${ch.title}`.replace(/[^\w\s.-]/g, '').slice(0, 80).trim();
    a.download = `${safe || 'chapter'}.wav`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }, [sentences, book, chapterIdx, voiceId]);

  const chapterCached = useMemo(() => {
    if (!sentences) return 0;
    const ch = book.chapters[chapterIdx];
    let n = 0;
    for (let i = ch.start; i < ch.end; i++) if (cached.has(i)) n++;
    return n;
  }, [cached, chapterIdx, sentences, book.chapters]);

  if (!sentences) {
    return <div className="empty"><IcSpinner /> <div style={{ marginTop: 10 }}>Opening book…</div></div>;
  }

  const ch = book.chapters[chapterIdx];
  const chLen = ch ? ch.end - ch.start : 0;
  const pct = (state.sentence / Math.max(1, sentences.length)) * 100;

  return (
    <div className="reader" style={{ ['--fs' as string]: settings.fontScale }}>
      <div className="reader-head">
        <button className="icon-btn" onClick={() => props.onClose(true)} title="Back to library"><IcBack /></button>
        <button className="icon-btn" onClick={() => setDrawer(true)} title="Chapters"><IcList /></button>
        <div style={{ minWidth: 0, flex: 1 }}>
          <div className="title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {book.title}
          </div>
          <div className="sub" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {ch?.title ?? ''} · {chapterCached}/{chLen} ready
            {cachedCount > 0 && <> · {fmtTime(duration)} · {fmtBytes(bytes)}</>}
          </div>
        </div>
        <select value={voiceId} onChange={(e) => setVoiceId(e.target.value)} title="Voice"
                style={{ maxWidth: 160 }}>
          {installedVoices.length === 0 && <option value="">no voice</option>}
          {installedVoices.map((id) => (
            <option key={id} value={id}>{shortLabelFor(id)}</option>
          ))}
        </select>
      </div>

      {error && (
        <div className="note err" style={{ margin: '10px 14px' }}>
          {error}{' '}
          {!installedVoices.length && (
            <button className="btn sm" onClick={props.onNeedVoice} style={{ marginLeft: 8 }}>Voices</button>
          )}
        </div>
      )}

      <div className="reader-body" ref={bodyRef} onScroll={() => { userScrolled.current = Date.now(); }}>
        <div className="prose">
          {sentences.map((s, i) => {
            const isCur = i === state.sentence;
            const prevChapter = i > 0 ? sentences[i - 1].chapter : -1;
            const newChapter = s.chapter !== prevChapter;
            const heading = /^[A-Z0-9][^.!?]{0,80}[.:]$/.test(s.text) && s.para && newChapter;
            return (
              <span key={s.key}>
                {newChapter && i > 0 && !sameAsChapterTitle(s.text, book.chapters[s.chapter]?.title) && (
                  <span className="chapter-tag">{book.chapters[s.chapter]?.title}</span>
                )}
                {!newChapter && s.para && <span className="p-break" />}
                <span
                  ref={isCur ? (el) => { curRef.current = el; } : undefined}
                  className={'s' + (isCur ? ' cur' : i < state.sentence ? ' done' : '') + (heading ? ' head' : '')}
                  onClick={() => void player.playFrom(i)}
                  title={cached.has(i) ? 'ready' : 'not rendered yet'}
                >
                  {s.text}{' '}
                </span>
              </span>
            );
          })}
        </div>
      </div>

      <div className="player">
        <div className="scrub">
          <span className="tnum">{state.sentence + 1}</span>
          <input type="range" min={0} max={Math.max(0, sentences.length - 1)} value={state.sentence}
                 onChange={(e) => void player.playFrom(Number(e.target.value))} />
          <span className="tnum" style={{ textAlign: 'right' }}>{sentences.length}</span>
        </div>
        <div className="row">
          <button className="icon-btn" onClick={() => void jumpChapter(-1)} title="Previous chapter"><IcPrev /></button>
          <button className="icon-btn" onClick={() => void player.skipSeconds(-15)} title="Back 15s"><IcBack15 /></button>
          <button className={`play${state.waiting ? ' busy' : ''}`}
                  onClick={() => void player.toggle()} disabled={!voiceId}
                  title={state.waiting ? 'Stop waiting' : state.playing ? 'Pause' : 'Play'}>
            {/* A bare spinner here read as "nothing you can do"; it is a stop
                control while waiting, with the ring showing work is happening. */}
            {state.playing || state.waiting ? <IcPause /> : <IcPlay />}
          </button>
          <button className="icon-btn" onClick={() => void player.skipSeconds(30)} title="Forward 30s"><IcFwd30 /></button>
          <button className="icon-btn" onClick={() => void jumpChapter(1)} title="Next chapter"><IcNext /></button>

          <div className="spacer" />

          <select value={settings.rate} title="Speed"
                  onChange={(e) => { const r = Number(e.target.value); void props.patch({ rate: r }); player.setRate(r); }}>
            {[0.7, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2].map((r) => (
              <option key={r} value={r}>{r}×</option>
            ))}
          </select>

          {bulk ? (
            <button className="btn sm" onClick={() => { cancelBulk.current = true; engine.cancel(); }}>
              <IcSpinner />{' '}
              {(() => { const q = (bulk.done / bulk.total) * 100;
                        return q < 10 ? q.toFixed(1) : Math.round(q); })()}% — stop
            </button>
          ) : (
            <>
              <button className="btn sm" title="Render this chapter for gapless offline listening"
                      onClick={() => void downloadAll(ch.start, ch.end)}>
                <IcDownload /> Chapter
              </button>
              <button className="btn sm" title="Render the whole book now"
                      onClick={() => void downloadAll(0)}>
                Whole book
              </button>
            </>
          )}
        </div>
        {speed && speed.factor > 0.9 && !speedHintOff && (
          <div className="note warn" style={{ margin: '0 0 7px' }}>
            This voice takes <strong>{speed.factor.toFixed(1)}&times; longer than real time</strong>{' '}
            to synthesise on this device
            {bulk
              ? <>, so this render needs roughly{' '}
                  <strong>{fmtEta(speed.msPer * (bulk.total - bulk.done))}</strong> more with the
                  app open. A lightweight voice from the Voices tab is several times faster.</>
              : <>, so listening straight through will keep pausing.
                  Render the book first with <strong>Whole book</strong>, or pick a lightweight
                  voice in the Voices tab.</>}
            <button className="btn sm" style={{ marginLeft: 10 }}
                    onClick={() => setSpeedHintOff(true)}>Dismiss</button>
          </div>
        )}
        <div className="status">
          {bulk
            ? <>Rendering {bulk.done.toLocaleString()} of {bulk.total.toLocaleString()} sentences
                {speed && <> · about {fmtEta(speed.msPer * (bulk.total - bulk.done))} left</>}
                {' — you can keep listening'}</>
            : state.waiting
              ? <><b>Synthesising sentence {state.sentence + 1}</b>
                  {speed && <> · about {fmtEta(speed.msPer)} per sentence</>}
                  {' — tap the button to stop, or pick another sentence'}</>
              : status || <>{Math.round(pct)}% through · {cachedCount}/{sentences.length} sentences rendered</>}
        </div>
      </div>

      {drawer && (
        <>
          <div className="scrim" onClick={() => setDrawer(false)} />
          <div className="drawer">
            <header style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ flex: 1 }}>Chapters</span>
              {canDownloadFiles && (
                <button className="btn sm ghost" onClick={() => void exportChapter()}
                        title="Save this chapter as a WAV file">
                  <IcDownload /> WAV
                </button>
              )}
            </header>
            <div className="list">
              {book.chapters.map((c, i) => {
                let have = 0;
                for (let k = c.start; k < c.end; k++) if (cached.has(k)) have++;
                const all = have === c.end - c.start;
                return (
                  <button key={i} aria-current={i === chapterIdx}
                          onClick={() => { void player.playFrom(c.start); setDrawer(false); }}>
                    {c.title}
                    <span className="n">
                      {c.end - c.start} sentences · {all ? 'ready offline' : `${have}/${c.end - c.start} rendered`}
                    </span>
                  </button>
                );
              })}
            </div>
            <div style={{ padding: 12, borderTop: '1px solid var(--line)' }}>
              <button className="btn sm danger" style={{ width: '100%' }}
                      onClick={async () => {
                        if (!confirm('Delete cached audio for this book? The text stays.')) return;
                        player.reset();
                        await clearAudio(book.id, voiceId);
                        requested.current.clear();
                        await refreshStats();
                        setCached(new Set());
                        setCachedCount(0);
                      }}>
                <IcTrash /> Clear cached audio ({fmtBytes(bytes)})
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
