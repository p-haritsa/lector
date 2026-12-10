import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { engine } from '../lib/tts/engine';
import { VOICES, voiceById, voiceLabel, type VoiceInfo } from '../lib/tts/voices';
import {
  KOKORO_MODEL, KOKORO_VOICES, KOKORO_VOICE_BYTES, kokoroId, isKokoro,
  kokoroVoiceById, kokoroVoiceName,
  type KokoroVoice,
} from '../lib/tts/kokoro';
import { playPreview, stopPreview } from '../lib/tts/preview';
import { labelFor } from '../lib/tts/label';
import { fmtBytes } from '../lib/audio/wav';
import { aKey, clearAudio, db, voiceEngine, type Settings, type StoredVoice } from '../lib/db';
import { IcDownload, IcPlay, IcSpinner, IcTrash, IcPlus } from './icons';
import { inFrame } from '../lib/env';
import { bundledVoices, installBundled, type BundledVoice } from '../lib/tts/bundled';

const PREVIEW = 'This is how I will read your books. The quick brown fox jumps over the lazy dog.';

/** Piper ids carry the speaker name lowercased with underscores — "amy",
 *  "hfc_female". Kokoro's are already written for people to read. */
const niceName = (n: string) => {
  const t = n.replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** Kokoro groups, in the order asked for: American, then British, then the rest. */
const GROUPS = [
  { key: 'us', label: 'American', match: (v: KokoroVoice) => v.country === 'United States' },
  { key: 'gb', label: 'British', match: (v: KokoroVoice) => v.country === 'Great Britain' },
  {
    key: 'other', label: 'Other languages',
    match: (v: KokoroVoice) => v.langName !== 'English',
  },
] as const;

export function Voices(props: { settings: Settings; patch: (p: Partial<Settings>) => Promise<void> }) {
  const [installed, setInstalled] = useState<StoredVoice[]>([]);
  const [busy, setBusy] = useState<{ id: string; loaded: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const [previewing, setPreviewing] = useState('');
  const [listening, setListening] = useState('');
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<'us' | 'gb' | 'other'>('us');
  const [showAllK, setShowAllK] = useState(false);
  const [modelReady, setModelReady] = useState(false);
  const [showPiper, setShowPiper] = useState(false);
  const [lang, setLang] = useState('en');
  const [showAll, setShowAll] = useState(false);
  // a phone file picker often only takes one file at a time, so the model and
  // its config can be chosen in separate goes and are held until both arrive
  const [pending, setPending] = useState<{ onnx?: File; cfg?: File }>({});
  const [bundled, setBundled] = useState<BundledVoice[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    setInstalled(await engine.storedVoices());
    setModelReady(await engine.kokoroModelReady());
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { void bundledVoices().then(setBundled); }, []);
  useEffect(() => stopPreview, []);

  const languages = useMemo(() => {
    const m = new Map<string, string>();
    for (const v of VOICES) m.set(v.lang.slice(0, 2), v.langName);
    return [...m].sort((a, b) => (a[0] === 'en' ? -1 : b[0] === 'en' ? 1 : a[1].localeCompare(b[1])));
  }, []);

  const have = new Set(installed.map((v) => v.id));

  const shownK = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      return KOKORO_VOICES.filter((v) =>
        (v.id + v.name + v.country + v.langName).toLowerCase().includes(q));
    }
    const g = GROUPS.find((x) => x.key === group)!;
    const list = KOKORO_VOICES.filter(g.match);
    // Picks first unless asked for everything; "other languages" is never
    // trimmed, because each language has only a voice or two to begin with.
    if (showAllK || group === 'other') return list;
    return list.filter((v) => v.rec);
  }, [query, group, showAllK]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return VOICES.filter((v) => {
      if (q) return (v.id + v.name + v.country + v.langName).toLowerCase().includes(q);
      if (v.lang.slice(0, 2) !== lang) return false;
      if (!showAll && lang === 'en' && !v.rec) return false;
      return true;
    }).sort((a, b) => Number(!!b.rec) - Number(!!a.rec) || a.id.localeCompare(b.id));
  }, [query, lang, showAll]);

  /** Play the bundled or remote sample for a voice not yet installed. */
  const listen = async (id: string) => {
    setError('');
    if (listening === id) { stopPreview(); setListening(''); return; }
    setListening(id);
    try {
      await playPreview(id, props.settings.rate);
    } catch {
      setError(
        isKokoro(id)
          ? 'Could not play that sample. Samples ship with the app, so this means the '
            + 'file is missing from this build — the voice itself will still work.'
          : 'Could not play that sample. Piper samples are fetched from the voice index, '
            + 'so this needs a connection.',
      );
    } finally {
      setListening((cur) => (cur === id ? '' : cur));
    }
  };

  const getKokoro = async (v: KokoroVoice) => {
    setError('');
    const total = (modelReady ? 0 : KOKORO_MODEL.bytes) + KOKORO_VOICE_BYTES;
    const id = kokoroId(v.id);
    setBusy({ id, loaded: 0, total });
    try {
      await engine.downloadKokoroVoice(v.id, (loaded, t) => setBusy({ id, loaded, total: t }));
      await refresh();
      if (!props.settings.voiceId) await props.patch({ voiceId: id });
    } catch (e) {
      setError(`Could not add ${v.name}: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const get = async (v: VoiceInfo) => {
    setError('');
    setBusy({ id: v.id, loaded: 0, total: v.bytes });
    try {
      await engine.downloadVoice(v.id, (loaded, total) => setBusy({ id: v.id, loaded, total }));
      await refresh();
      if (!props.settings.voiceId) await props.patch({ voiceId: v.id });
    } catch (e) {
      setError(
        `Could not download ${v.id}: ${(e as Error).message}. ` +
        'If you have no connection, use "Add from file" below instead.',
      );
    } finally {
      setBusy(null);
    }
  };

  const getBundled = async (v: BundledVoice) => {
    setError('');
    setBusy({ id: v.id, loaded: 0, total: v.bytes });
    try {
      await installBundled(v, (loaded, total) => setBusy({ id: v.id, loaded, total }));
      await refresh();
      if (!props.settings.voiceId) await props.patch({ voiceId: v.id });
    } catch (e) {
      setError(`Could not load the included voice: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  /** Real synthesis with an installed voice, not a canned sample. */
  const preview = async (id: string) => {
    setError('');
    setPreviewing(id);
    try {
      await engine.useVoice(id, props.settings.threads);
      const bookId = '__preview';
      await engine.render(bookId, id, [{ index: 0, text: PREVIEW }], 1);
      const row = await (await db()).get('audio', aKey(bookId, id, 0));
      if (row) {
        const a = new Audio(URL.createObjectURL(row.wav));
        a.playbackRate = props.settings.rate;
        await a.play();
      }
      setTimeout(() => void clearAudio(bookId), 20000);
    } catch (e) {
      setError(String((e as Error).message ?? e));
    } finally {
      setPreviewing('');
    }
  };

  /** Side-load a model pair from disk, for a fully air-gapped setup. */
  const addFromFiles = async (files: FileList) => {
    setError('');
    const list = Array.from(files);
    const next = { ...pending };
    for (const f of list) {
      if (f.name.endsWith('.onnx')) next.onnx = f;
      else if (f.name.endsWith('.json')) next.cfg = f;
    }
    setPending(next);
    const { onnx, cfg } = next;
    if (!onnx || !cfg) return; // wait for the other half
    try {
      const id = onnx.name.replace(/\.onnx$/, '');
      const info = voiceById(id);
      await engine.importVoice(
        id, await onnx.arrayBuffer(), JSON.parse(await cfg.text()),
        info?.name ?? id, info ? `${info.langName} (${info.country})` : 'imported', info?.quality ?? '',
      );
      await refresh();
      setPending({});
      if (!props.settings.voiceId) await props.patch({ voiceId: id });
    } catch (e) {
      setError(`Import failed: ${(e as Error).message}`);
    }
  };
  /** Catalogue ids, so a side-loaded voice can be told from a listed one. */
  const catalogued = useMemo(() => new Set([
    ...KOKORO_VOICES.map((v) => kokoroId(v.id)),
    ...VOICES.map((v) => v.id),
  ]), []);

  const installedK = installed.filter((v) => voiceEngine(v) === 'kokoro');
  const installedP = installed.filter(
    (v) => voiceEngine(v) !== 'kokoro' && catalogued.has(v.id));
  const custom = installed.filter((v) => !catalogued.has(v.id));
  // A voice you have is shown once, at the top of its engine's list, so the
  // browse lists below never repeat it.
  const browseK = shownK.filter((v) => !have.has(kokoroId(v.id)));
  const browseP = shown.filter((v) => !have.has(v.id));

  const CHIP = { inuse: 'In use', installed: 'Installed', included: 'Included',
                 stale: 'Update needed' } as const;

  /** Re-download a voice whose model build this version no longer ships. */
  const updateKokoro = async (v: StoredVoice) => {
    const info = kokoroVoiceById(kokoroVoiceName(v.id));
    if (!info) { setError(`Cannot update ${labelFor(v.id)}: not in the catalogue.`); return; }
    await getKokoro(info);
  };

  /** A stored voice's display name and its one meta line, from whichever
   *  catalogue it came from; falls back to what was stored for side-loads. */
  const describe = (v: StoredVoice) => {
    if (voiceEngine(v) === 'kokoro') {
      const k = kokoroVoiceById(kokoroVoiceName(v.id));
      return {
        name: k?.name ?? kokoroVoiceName(v.id),
        rec: !!k?.rec,
        meta: [k?.country ?? k?.langName, k && (k.female ? 'female' : 'male'),
               'natural', `${fmtBytes(v.bytes)} + shared model`]
          .filter(Boolean).join(' · '),
      };
    }
    const pv = voiceById(v.id);
    return {
      name: niceName(pv?.name ?? v.name ?? v.id),
      rec: !!pv?.rec,
      meta: [pv?.country ?? v.language, pv?.quality ?? v.quality, 'lightweight',
             fmtBytes(v.bytes)].filter(Boolean).join(' · '),
    };
  };

  const bar = (id: string) => busy?.id === id && (
    <div className="bar" style={{ marginTop: 9 }}>
      <i style={{ width: `${Math.round((busy.loaded / Math.max(1, busy.total)) * 100)}%` }} />
    </div>
  );

  /**
   * One voice, whatever its engine and whatever state it is in. Everything
   * stacks: name, then a single dim meta line, then the buttons on their own
   * row. Nothing sits beside the name, so a long name on a narrow phone
   * wraps like a sentence instead of squeezing the row until the actions
   * overlap the text.
   */
  const card = (o: {
    id: string; name: string; meta: ReactNode; rec?: boolean;
    chip?: 'inuse' | 'installed' | 'included' | 'stale' | null;
    warn?: ReactNode; actions: ReactNode;
  }) => (
    <div className={`vcard${o.chip === 'inuse' ? ' is-current' : ''}`} key={o.id}>
      <div className="vcard-top">
        <span className="vcard-name">{o.name}</span>
        {o.chip && <span className={`chip ${o.chip}`}>{CHIP[o.chip]}</span>}
      </div>
      <div className="vcard-meta">
        {o.rec && <><span className="rec">Good for books</span> · </>}{o.meta}
      </div>
      {o.warn && <div className="vcard-warn">{o.warn}</div>}
      {bar(o.id)}
      <div className="vcard-acts">{o.actions}</div>
    </div>
  );

  const listenBtn = (id: string) => (
    <button className="btn sm" onClick={() => void listen(id)} title="Hear this voice">
      {listening === id ? <IcSpinner /> : <IcPlay size={15} />} Listen
    </button>
  );

  const getBtn = (id: string, onClick: () => void) => (
    <button className="btn sm primary" onClick={onClick} disabled={!!busy}>
      {busy?.id === id
        ? <>{fmtBytes(busy.loaded)} / {fmtBytes(busy.total)}</>
        : <><IcDownload /> Get</>}
    </button>
  );

  /** What you can do with a voice you already have. */
  const installedActions = (v: StoredVoice) => (engine.kokoroStale(v) ? (
    <>
      <button className="btn sm primary" disabled={!!busy}
              onClick={() => void updateKokoro(v)}>
        {busy?.id === v.id
          ? <>{fmtBytes(busy.loaded)} / {fmtBytes(busy.total)}</>
          : <><IcDownload /> Update voice</>}
      </button>
      <button className="btn sm danger spacer" title={`Delete ${labelFor(v.id)}`}
              onClick={async () => {
                if (!confirm(`Delete ${labelFor(v.id)}?`)) return;
                await engine.deleteVoice(v.id);
                await refresh();
              }}>
        <IcTrash />
      </button>
    </>
  ) : (
    <>
      <button className="btn sm" onClick={() => void preview(v.id)} disabled={!!previewing}>
        {previewing === v.id ? <IcSpinner /> : <IcPlay size={15} />} Preview
      </button>
      {props.settings.voiceId !== v.id && (
        <button className="btn sm primary" onClick={() => void props.patch({ voiceId: v.id })}>
          Use for reading
        </button>
      )}
      <button className="btn sm danger spacer" title={`Delete ${labelFor(v.id)}`}
              onClick={async () => {
                if (!confirm(`Delete ${labelFor(v.id)}?`)) return;
                await engine.deleteVoice(v.id);
                await refresh();
              }}>
        <IcTrash />
      </button>
    </>
  ));

  const installedCard = (v: StoredVoice) => {
    const d = describe(v);
    const stale = engine.kokoroStale(v);
    return card({
      // no "good for books" here: you already have it, so it recommends nothing
      id: v.id, name: d.name, meta: d.meta,
      chip: stale ? 'stale' : props.settings.voiceId === v.id ? 'inuse' : 'installed',
      warn: stale
        ? 'Installed with an older model that returned silent audio for some '
          + 'sentences. Update to the fixed model (82 MB).'
        : undefined,
      actions: installedActions(v),
    });
  };

  return (
    <div className="wrap">
      <h1>Voices</h1>
      <p className="lede">
        Every voice runs on this device. Tap <strong>Listen</strong> to hear one before you
        download anything.
      </p>

      {error && <div className="note err">{error}</div>}

      {inFrame ? (
        <>
          {installed.length > 0 && (
            <>
              <h2 className="sec">Your voices</h2>
              <div className="vlist">{installed.map(installedCard)}</div>
            </>
          )}
          <h2 className="sec">Add a voice</h2>
          <div className="note">
            The voice catalogue needs to reach the model index, which this preview frame blocks.
            {bundled ? ' Use the included voice below, or add' : ' Add'} a voice from files
            below — they all work the same once installed.
          </div>
        </>
      ) : (
        <>
          <h2 className="sec">Natural voices</h2>
          <div className="note">
            These are <strong>Kokoro</strong>: noticeably more human than the lightweight voices,
            and all {KOKORO_VOICES.length} of them share a single {fmtBytes(KOKORO_MODEL.bytes)}{' '}
            model.{' '}
            {modelReady
              ? <>You already have that model, so any further voice costs just{' '}
                  {fmtBytes(KOKORO_VOICE_BYTES)}.</>
              : <>The first voice downloads it; every voice after that costs{' '}
                  {fmtBytes(KOKORO_VOICE_BYTES)}.</>}
          </div>

          {/* Yours first, and never hidden by the group picker below: the
              filter is for browsing, not for finding what you already have. */}
          <div className="vlist">{installedK.map(installedCard)}</div>

          <div className="filters">
            <input type="text" placeholder="Search all voices…" value={query}
                   onChange={(e) => setQuery(e.target.value)} />
            {!query.trim() && (
              <>
                <select value={group} onChange={(e) => setGroup(e.target.value as typeof group)}>
                  {GROUPS.map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
                </select>
                {group !== 'other' && (
                  <button className="btn sm" onClick={() => setShowAllK((s) => !s)}>
                    {showAllK ? 'Show picks only' : 'Show all'}
                  </button>
                )}
              </>
            )}
          </div>

          {browseK.length === 0 && (
            <div className="note">
              {query.trim() ? 'No voices match that search.' : 'You already have all of these.'}
            </div>
          )}

          <div className="vlist">{browseK.map((v) => {
            const id = kokoroId(v.id);
            // "American" and "British" already say the language; the other
            // group and a free search do not, so name it there.
            // The picker above already says American or British, so naming the
            // country again on every card says nothing; the other group and a
            // free search span languages, so there it is the useful part.
            const where = (query.trim() || group === 'other') ? v.langName : null;
            return card({
              id, name: v.name,
              // Everything is a pick until you ask for all of them, and a badge
              // every row carries is not a badge.
              rec: v.rec && (showAllK || !!query.trim()),
              // Say what pressing Get actually costs, not what the voice file
              // weighs. The 510 KB style file IS the voice, but the first one
              // you add drags the 82 MB shared model behind it, and a card
              // that reads "510 KB" next to an 82 MB progress bar looks like
              // a lie rather than a shared download.
              meta: [where, v.female ? 'female' : 'male', v.grade && `grade ${v.grade}`,
                     modelReady
                       ? fmtBytes(KOKORO_VOICE_BYTES)
                       : `${fmtBytes(KOKORO_MODEL.bytes + KOKORO_VOICE_BYTES)} with shared model`,
                    ].filter(Boolean).join(' · '),
              warn: v.support !== 'full' && (
                v.espeak === 'cmn'
                  ? 'This app phonemises with espeak-ng, which drops Mandarin tone marks.'
                  : v.espeak === 'ja'
                    ? 'espeak-ng mis-reads Japanese here; the result runs far too long.'
                    : 'espeak-ng does not cover this language well.'),
              actions: <>{listenBtn(id)}{getBtn(id, () => void getKokoro(v))}</>,
            });
          })}</div>

          <h2 className="sec">
            Lightweight voices{' '}
            <button className="btn sm" onClick={() => setShowPiper((s) => !s)}>
              {showPiper ? 'Hide' : 'Show'}
            </button>
          </h2>
          <div className="note">
            These are <strong>Piper</strong>: plainer, but several times faster to synthesise, so
            they are the ones to use on a slow device or when you want a book rendered in a hurry.
            One model per voice, {VOICES.length} voices across {languages.length} languages.
          </div>

          <div className="vlist">{installedP.map(installedCard)}</div>

          {showPiper && (
            <>
              <div className="filters">
                <select value={lang} onChange={(e) => setLang(e.target.value)} disabled={!!query.trim()}>
                  {languages.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                </select>
                {lang === 'en' && !query.trim() && (
                  <button className="btn sm" onClick={() => setShowAll((s) => !s)}>
                    {showAll ? 'Show picks only' : 'Show all English'}
                  </button>
                )}
              </div>

              <div className="vlist">{browseP.map((v) => card({
                id: v.id, name: niceName(v.name),
                rec: v.rec && (showAll || !!query.trim()),
                meta: [v.country, v.quality, `${fmtBytes(v.bytes)} download`].join(' · '),
                actions: <>{listenBtn(v.id)}{getBtn(v.id, () => void get(v))}</>,
              }))}</div>
            </>
          )}
        </>
      )}

      {!inFrame && custom.length > 0 && (
        <>
          <h2 className="sec">Added by you</h2>
          <div className="vlist">{custom.map(installedCard)}</div>
        </>
      )}

      {bundled && bundled.some((v) => !have.has(v.id)) && (
        <>
          <h2 className="sec">Included with this app</h2>
          <div className="vlist">{bundled.filter((v) => !have.has(v.id)).map((v) => card({
            id: v.id, name: v.name, chip: 'included',
            meta: `${v.language} · ${v.quality} · ${fmtBytes(v.bytes)}, already inside this app`,
            actions: (
              <button className="btn sm primary" disabled={!!busy} onClick={() => void getBundled(v)}>
                {busy?.id === v.id
                  ? <>{fmtBytes(busy.loaded)} / {fmtBytes(busy.total)}</>
                  : <>Add this voice</>}
              </button>
            ),
          }))}</div>
        </>
      )}

      <h2 className="sec">Add a voice from files</h2>
      <div className="note">
        A Piper voice is just two files: <code>name.onnx</code> (the model) and{' '}
        <code>name.onnx.json</code> (its settings). Put them on this device from anywhere — a
        download, a USB stick, another phone — and load them here. Nothing is requested from the
        network.
        {inFrame && (
          <div style={{ marginTop: 8, color: 'var(--text)' }}>
            This is the only way to add a voice while the app runs in a preview frame, because the
            frame blocks requests to other sites.
          </div>
        )}
        <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <button className="btn sm" onClick={() => fileRef.current?.click()}>
            <IcPlus /> Choose files
          </button>
          <input ref={fileRef} type="file" multiple accept=".onnx,.json,application/json" hidden
                 onChange={(e) => {
                   if (e.target.files) void addFromFiles(e.target.files);
                   e.target.value = '';
                 }} />
          <span style={{ fontSize: 12.5 }}>
            {pending.onnx || pending.cfg ? (
              <>
                got <strong style={{ color: 'var(--ok)' }}>
                  {pending.onnx ? pending.onnx.name : pending.cfg!.name}
                </strong>
                {' — now choose the '}
                {pending.onnx ? '.onnx.json settings file' : '.onnx model file'}
              </>
            ) : (
              'You can pick them both at once, or one after the other.'
            )}
          </span>
        </div>
      </div>
    </div>
  );
}
