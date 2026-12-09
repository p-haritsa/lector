import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { engine } from '../lib/tts/engine';
import { VOICES, voiceById, voiceLabel, DEFAULT_VOICE, type VoiceInfo } from '../lib/tts/voices';
import { fmtBytes } from '../lib/audio/wav';
import { aKey, clearAudio, db, type Settings, type StoredVoice } from '../lib/db';
import { IcCheck, IcDownload, IcMic, IcPlay, IcSpinner, IcTrash, IcPlus } from './icons';
import { inFrame } from '../lib/env';
import { bundledVoices, installBundled, type BundledVoice } from '../lib/tts/bundled';

const PREVIEW = 'This is how I will read your books. The quick brown fox jumps over the lazy dog.';

export function Voices(props: { settings: Settings; patch: (p: Partial<Settings>) => Promise<void> }) {
  const [installed, setInstalled] = useState<StoredVoice[]>([]);
  const [busy, setBusy] = useState<{ id: string; loaded: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const [previewing, setPreviewing] = useState('');
  const [query, setQuery] = useState('');
  const [lang, setLang] = useState('en');
  const [showAll, setShowAll] = useState(false);
  // a phone file picker often only takes one file at a time, so the model and
  // its config can be chosen in separate goes and are held until both arrive
  const [pending, setPending] = useState<{ onnx?: File; cfg?: File }>({});
  const [bundled, setBundled] = useState<BundledVoice[] | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => setInstalled(await engine.storedVoices()), []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { void bundledVoices().then(setBundled); }, []);

  const languages = useMemo(() => {
    const m = new Map<string, string>();
    for (const v of VOICES) m.set(v.lang.slice(0, 2), v.langName);
    return [...m].sort((a, b) => (a[0] === 'en' ? -1 : b[0] === 'en' ? 1 : a[1].localeCompare(b[1])));
  }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return VOICES.filter((v) => {
      if (q) return (v.id + v.name + v.country + v.langName).toLowerCase().includes(q);
      if (v.lang.slice(0, 2) !== lang) return false;
      if (!showAll && lang === 'en' && !v.rec) return false;
      return true;
    }).sort((a, b) => Number(!!b.rec) - Number(!!a.rec) || a.id.localeCompare(b.id));
  }, [query, lang, showAll]);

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

  const have = new Set(installed.map((v) => v.id));

  return (
    <div className="wrap">
      <h1>Voices</h1>
      <p className="lede">
        Each voice is a neural model that runs on your own device. Download one once (60–120&nbsp;MB)
        and it is yours offline forever. {VOICES.length} voices across {languages.length} languages.
      </p>

      {error && <div className="note err">{error}</div>}

      {installed.length > 0 && (
        <>
          <h2 className="sec">Installed</h2>
          {installed.map((v) => {
            const info = voiceById(v.id);
            const isDefault = props.settings.voiceId === v.id || (!props.settings.voiceId && v.id === DEFAULT_VOICE);
            return (
              <div className="row-item" key={v.id}>
                <IcMic />
                <div className="grow">
                  <div className="n">
                    {info ? voiceLabel(info) : v.id}{' '}
                    {isDefault && <span className="badge ok">default</span>}
                  </div>
                  <div className="d">{v.id} · {fmtBytes(v.bytes)}</div>
                </div>
                <button className="btn sm" onClick={() => void preview(v.id)} disabled={!!previewing}>
                  {previewing === v.id ? <IcSpinner /> : <IcPlay size={15} />} Preview
                </button>
                {!isDefault && (
                  <button className="btn sm" onClick={() => void props.patch({ voiceId: v.id })}>
                    Make default
                  </button>
                )}
                <button className="btn sm danger" title="Delete"
                        onClick={async () => {
                          if (!confirm(`Delete voice ${v.id}?`)) return;
                          await engine.deleteVoice(v.id);
                          await refresh();
                        }}>
                  <IcTrash />
                </button>
              </div>
            );
          })}
        </>
      )}

      {bundled && bundled.some((v) => !have.has(v.id)) && (
        <>
          <h2 className="sec">Included with this app</h2>
          {bundled.filter((v) => !have.has(v.id)).map((v) => (
            <div className="row-item" key={v.id}>
              <IcMic />
              <div className="grow">
                <div className="n">{v.name} <span className="badge">no download needed</span></div>
                <div className="d">
                  {v.language} · {v.quality} · {fmtBytes(v.bytes)}, already part of this app
                </div>
                {busy?.id === v.id && (
                  <div className="bar" style={{ marginTop: 7 }}>
                    <i style={{ width: `${Math.round((busy.loaded / Math.max(1, busy.total)) * 100)}%` }} />
                  </div>
                )}
              </div>
              <button className="btn sm primary" disabled={!!busy} onClick={() => void getBundled(v)}>
                {busy?.id === v.id
                  ? <>{fmtBytes(busy.loaded)} / {fmtBytes(busy.total)}</>
                  : <><IcCheck /> Use this voice</>}
              </button>
            </div>
          ))}
        </>
      )}

      <h2 className="sec">{bundled ? 'Other voices' : 'Add a voice'}</h2>
      {inFrame ? (
        <div className="note">
          The {VOICES.length}-voice catalogue needs to reach the Piper voice index, which this
          preview frame blocks. {bundled ? 'Use the included voice above, or add' : 'Add'} any
          other Piper voice from files below — they all work the same once installed.
        </div>
      ) : (
        <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <input type="text" placeholder="Search voices…" value={query}
               onChange={(e) => setQuery(e.target.value)} style={{ flex: '1 1 180px' }} />
        <select value={lang} onChange={(e) => setLang(e.target.value)} disabled={!!query.trim()}>
          {languages.map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select>
        {lang === 'en' && !query.trim() && (
          <button className="btn sm" onClick={() => setShowAll((s) => !s)}>
            {showAll ? 'Show picks only' : `Show all ${VOICES.filter((v) => v.lang.startsWith('en')).length} English`}
          </button>
        )}
      </div>

      {shown.length === 0 && <div className="note">No voices match that search.</div>}

      {shown.map((v) => (
        <div className="row-item" key={v.id}>
          <div className="grow">
            <div className="n">
              {voiceLabel(v)} {v.rec && <span className="badge">good for books</span>}
              {have.has(v.id) && <span className="badge ok">installed</span>}
            </div>
            <div className="d">{v.id} · {fmtBytes(v.bytes)} download</div>
            {busy?.id === v.id && (
              <div className="bar" style={{ marginTop: 7 }}>
                <i style={{ width: `${Math.round((busy.loaded / Math.max(1, busy.total)) * 100)}%` }} />
              </div>
            )}
          </div>
          {have.has(v.id) ? (
            <span style={{ color: 'var(--ok)' }}><IcCheck /></span>
          ) : (
            <button className="btn sm primary" onClick={() => void get(v)} disabled={!!busy}>
              {busy?.id === v.id
                ? <>{fmtBytes(busy.loaded)} / {fmtBytes(busy.total)}</>
                : <><IcDownload /> Get</>}
            </button>
          )}
        </div>
      ))}
      </>
      )}

      <h2 className="sec">Add a voice from files</h2>
      <div className="note">
        A voice is just two files: <code>name.onnx</code> (the model) and{' '}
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
