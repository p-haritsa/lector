import { useCallback, useEffect, useRef, useState } from 'react';
import { deleteBook, listBooks, type Book, type Settings } from '../lib/db';
import { importFile, estimateMinutes } from '../lib/import';
import { engine } from '../lib/tts/engine';
import { IcBook, IcPlus, IcTrash, IcSpinner, IcWifiOff } from './icons';
import { inFrame, offlineInstallAvailable } from '../lib/env';

const ACCEPT = '.pdf,.epub,.txt,.md';

export function Library(props: {
  onOpen: (b: Book) => void;
  onGoVoices: () => void;
  settings: Settings;
}) {
  const [books, setBooks] = useState<Book[] | null>(null);
  const [busy, setBusy] = useState<{ name: string; frac: number; note: string } | null>(null);
  const [error, setError] = useState('');
  const [over, setOver] = useState(false);
  const [hasVoice, setHasVoice] = useState<boolean | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => setBooks(await listBooks()), []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => { void engine.storedVoices().then((v) => setHasVoice(v.length > 0)); }, []);

  const handleFiles = useCallback(async (files: FileList | File[]) => {
    setError('');
    for (const file of Array.from(files)) {
      setBusy({ name: file.name, frac: 0, note: 'starting' });
      try {
        await importFile(file, (p) => setBusy({ name: file.name, frac: p.frac, note: p.note }));
        await refresh();
      } catch (e) {
        setError(`${file.name}: ${(e as Error).message}`);
      } finally {
        setBusy(null);
      }
    }
  }, [refresh]);

  const remove = async (b: Book) => {
    if (!confirm(`Remove "${b.title}" and its cached audio?`)) return;
    await deleteBook(b.id);
    await refresh();
  };

  return (
    <div className="wrap">
      <h1>Your library</h1>
      <p className="lede">
        Add a PDF or EPUB and it becomes an audiobook on this device. Text extraction and speech
        both run locally — the only thing ever downloaded is the voice itself, once.
      </p>

      {hasVoice === false && (
        <div className="note">
          <strong style={{ color: 'var(--text)' }}>One setup step left.</strong> You need a voice
          before anything can be read aloud.{' '}
          <button className="btn sm primary" style={{ marginLeft: 6 }} onClick={props.onGoVoices}>
            Get a voice
          </button>
        </div>
      )}

      <div
        className={'drop' + (over ? ' over' : '')}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void handleFiles(e.dataTransfer.files); }}
        style={{ marginBottom: 22 }}
      >
        {busy ? (
          <>
            <div style={{ display: 'flex', gap: 8, justifyContent: 'center', alignItems: 'center', marginBottom: 10 }}>
              <IcSpinner /> <strong style={{ color: 'var(--text)' }}>{busy.name}</strong>
            </div>
            <div className="bar" style={{ maxWidth: 320, margin: '0 auto 8px' }}>
              <i style={{ width: `${Math.round(busy.frac * 100)}%` }} />
            </div>
            <div style={{ fontSize: 12.5 }}>{busy.note}</div>
          </>
        ) : (
          <>
            <div style={{ marginBottom: 12, fontSize: 14 }}>
              Drop a <strong style={{ color: 'var(--text)' }}>PDF</strong>,{' '}
              <strong style={{ color: 'var(--text)' }}>EPUB</strong> or text file here
            </div>
            <button className="btn primary" onClick={() => fileRef.current?.click()}>
              <IcPlus /> Choose a file
            </button>
            <input ref={fileRef} type="file" accept={ACCEPT} multiple hidden
                   onChange={(e) => e.target.files && void handleFiles(e.target.files)} />
          </>
        )}
      </div>

      {error && <div className="note err">{error}</div>}

      {books === null ? null : books.length === 0 ? (
        <div className="empty">
          <IcBook size={34} />
          <h2>Nothing here yet</h2>
          <p>
            Once a book is added, its text lives on this device. You can go fully offline from then
            on — including aeroplane mode.
          </p>
        </div>
      ) : (
        <div className="grid">
          {books.map((b) => {
            const pct = b.sentenceCount ? (b.progress.sentence / b.sentenceCount) * 100 : 0;
            return (
              <div key={b.id} className="card">
                <button className="card" style={{ border: 0, padding: 0, background: 'transparent' }}
                        onClick={() => props.onOpen(b)}>
                  <div className="t">{b.title}</div>
                  {b.author && <div className="a">{b.author}</div>}
                  <div className="meta">
                    <span className="badge">{b.source}</span>
                    <span>{b.chapters.length} ch</span>
                    <span>{b.wordCount.toLocaleString()} words</span>
                    <span>≈{estimateMinutes(b.wordCount, props.settings.rate)} min</span>
                  </div>
                </button>
                {pct > 0.5 && (
                  <div className="bar" title={`${pct.toFixed(0)}% listened`}>
                    <i style={{ width: `${pct}%` }} />
                  </div>
                )}
                <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                  <button className="btn sm primary" style={{ flex: 1 }} onClick={() => props.onOpen(b)}>
                    {pct > 0.5 ? 'Resume' : 'Listen'}
                  </button>
                  <button className="btn sm danger" onClick={() => void remove(b)} title="Remove">
                    <IcTrash />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="note" style={{ marginTop: 28, display: 'flex', gap: 10, alignItems: 'flex-start' }}>
        <IcWifiOff />
        {offlineInstallAvailable ? (
          <div>
            Everything except the first voice download works with no connection. Install this app to
            your home screen (Android) or desktop (Windows) and it keeps working in aeroplane mode.
          </div>
        ) : (
          <div>
            <strong style={{ color: 'var(--text)' }}>Preview frame.</strong> Your books, voices and
            generated audio are still saved on this device and survive a reload. But this frame
            blocks the offline installer and file downloads, and runs speech on a single core, so
            synthesis is several times slower than it needs to be. Serving the app from its own
            address lifts all three limits.
          </div>
        )}
      </div>
    </div>
  );
}
