import { useEffect, useState } from 'react';
import { db, storageUsage, type Settings } from '../lib/db';
import { engine, threadCount } from '../lib/tts/engine';
import { voiceEngine } from '../lib/db';
import { fmtBytes } from '../lib/audio/wav';

export function SettingsView(props: { settings: Settings; patch: (p: Partial<Settings>) => Promise<void> }) {
  const { settings, patch } = props;
  const [usage, setUsage] = useState<{ used: number; quota: number } | null>(null);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [counts, setCounts] = useState({ books: 0, audio: 0, voices: 0 });
  const [speed, setSpeed] = useState<{ factor: number; clips: number } | null>(null);
  const [kinds, setKinds] = useState({ kokoro: 0, piper: 0 });

  useEffect(() => {
    void storageUsage().then(setUsage);
    void navigator.storage?.persisted?.().then(setPersisted);
    void (async () => {
      const d = await db();
      setCounts({
        books: await d.count('books'),
        audio: await d.count('audio'),
        voices: await d.count('voices'),
      });
      const vs = await d.getAll('voices');
      setKinds({
        kokoro: vs.filter((v) => voiceEngine(v) === 'kokoro').length,
        piper: vs.filter((v) => voiceEngine(v) === 'piper').length,
      });
    })();
    const off = engine.on('stats', (st) => {
      setSpeed(st.rendered >= 3 && st.audioSec > 0
        ? { factor: st.ms / 1000 / st.audioSec, clips: st.rendered }
        : null);
    });
    return () => { off(); };
  }, []);

  const requestPersist = async () => {
    const ok = await navigator.storage?.persist?.();
    setPersisted(!!ok);
  };

  return (
    <div className="wrap narrow">
      <h1>Settings</h1>
      <p className="lede">Everything here is stored on this device only.</p>

      <h2 className="sec">Reading</h2>
      <div className="row-item">
        <div className="grow">
          <div className="n">Theme</div>
          <div className="d">Sepia is easiest on the eyes for long sessions</div>
        </div>
        <select value={settings.theme} onChange={(e) => void patch({ theme: e.target.value as Settings['theme'] })}>
          <option value="dark">Dark</option>
          <option value="light">Light</option>
          <option value="sepia">Sepia</option>
        </select>
      </div>
      <div className="row-item">
        <div className="grow">
          <div className="n">Text size</div>
          <div className="d">{Math.round(settings.fontScale * 100)}%</div>
        </div>
        <input type="range" min={0.8} max={1.8} step={0.05} value={settings.fontScale}
               onChange={(e) => void patch({ fontScale: Number(e.target.value) })} style={{ width: 150 }} />
      </div>
      <div className="row-item">
        <div className="grow">
          <div className="n">Default speed</div>
          <div className="d">Applied instantly, no re-rendering needed</div>
        </div>
        <select value={settings.rate} onChange={(e) => void patch({ rate: Number(e.target.value) })}>
          {[0.7, 0.85, 1, 1.15, 1.3, 1.5, 1.75, 2].map((r) => <option key={r} value={r}>{r}×</option>)}
        </select>
      </div>
      <label className="toggle">
        <input type="checkbox" checked={settings.autoScroll}
               onChange={(e) => void patch({ autoScroll: e.target.checked })} />
        Follow along — scroll the text automatically while reading aloud
      </label>
      <label className="toggle">
        <input type="checkbox" checked={settings.skipHeadings}
               onChange={(e) => void patch({ skipHeadings: e.target.checked })} />
        Skip headings when reading aloud (applies to newly added books)
      </label>

      <h2 className="sec">Performance</h2>
      <div className="row-item">
        <div className="grow">
          <div className="n">Synthesis threads</div>
          <div className="d">
            {self.crossOriginIsolated
              ? `Using ${threadCount(settings.threads)} of ${navigator.hardwareConcurrency || '?'} cores`
              : 'Single-threaded — this page is not cross-origin isolated, so WASM threads are off'}
          </div>
        </div>
        <select value={settings.threads} onChange={(e) => void patch({ threads: Number(e.target.value) })}>
          <option value={0}>Auto</option>
          {[1, 2, 3, 4, 6, 8].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
      <div className="kv">
        <span>Compute backend</span>
        <span>{engine.backend === 'webgpu' ? 'WebGPU' : 'WebAssembly (CPU)'}</span>
      </div>
      <div className="kv">
        <span>Measured synthesis speed</span>
        <span>
          {speed
            ? `${speed.factor.toFixed(2)}x realtime over ${speed.clips} clips`
            : 'read something aloud to measure'}
        </span>
      </div>
      {speed && (
        <div className="note" style={{ marginTop: 10 }}>
          {speed.factor < 1
            ? <>Under 1&times; means synthesis outruns listening, so a book streams as you read it.</>
            : <>Over 1&times; means synthesis is slower than listening. Use <strong>Whole
                book</strong> in the reader to render ahead, or switch to a lightweight voice.</>}
        </div>
      )}

      <h2 className="sec">Storage</h2>
      <div className="kv"><span>Books</span><span>{counts.books}</span></div>
      <div className="kv"><span>Voices installed</span><span>{counts.voices}</span></div>
      <div className="kv"><span>Cached audio clips</span><span>{counts.audio.toLocaleString()}</span></div>
      {usage && (
        <>
          <div className="kv"><span>Used on this device</span><span>{fmtBytes(usage.used)}</span></div>
          <div className="kv"><span>Available to this app</span><span>{fmtBytes(usage.quota)}</span></div>
        </>
      )}
      <div className="row-item" style={{ marginTop: 12 }}>
        <div className="grow">
          <div className="n">Protect from automatic cleanup</div>
          <div className="d">
            {persisted
              ? 'Granted — the browser will not evict your books or voices'
              : 'Browsers may clear storage when space runs low. Granting this keeps your library safe.'}
          </div>
        </div>
        {!persisted && <button className="btn sm" onClick={() => void requestPersist()}>Request</button>}
      </div>

      <h2 className="sec">About</h2>
      <div className="note">
        Speech comes from one of two sets of neural models, both running on this device:{' '}
        <strong>Kokoro-82M</strong> (Apache-2.0) for the natural voices
        {kinds.kokoro > 0 && <> — {kinds.kokoro} installed</>}, and <strong>Piper</strong> VITS
        models (MIT) for the lightweight ones
        {kinds.piper > 0 && <> — {kinds.piper} installed</>}. Both run through ONNX Runtime, and
        both are fed by espeak-ng compiled to WebAssembly, which turns text into phonemes and
        never produces any sound itself. PDF text comes from pdf.js. No account, no server, no
        telemetry: after the first voice download you can disable networking entirely and nothing
        changes.
      </div>
    </div>
  );
}
