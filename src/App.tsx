import { useCallback, useEffect, useState } from 'react';
import { getSettings, saveSettings, type Book, type Settings } from './lib/db';
import { Library } from './ui/Library';
import { Reader } from './ui/Reader';
import { Voices } from './ui/Voices';
import { SettingsView } from './ui/Settings';
import { IcBook, IcGear, IcMic } from './ui/icons';

type View = 'library' | 'voices' | 'settings';

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [view, setView] = useState<View>('library');
  const [book, setBook] = useState<Book | null>(null);

  useEffect(() => { void getSettings().then(setSettings); }, []);
  useEffect(() => {
    if (settings) document.documentElement.dataset.theme = settings.theme;
  }, [settings?.theme]);

  const patch = useCallback(async (p: Partial<Settings>) => {
    setSettings(await saveSettings(p));
  }, []);

  if (!settings) return null;

  if (book) {
    return (
      <Reader
        book={book}
        settings={settings}
        patch={patch}
        onClose={(updated) => { setBook(null); if (updated) void 0; }}
        onNeedVoice={() => { setBook(null); setView('voices'); }}
      />
    );
  }

  return (
    <div className="app">
      <div className="topbar">
        <div className="brand"><IcBook size={20} /><span>Lector</span></div>
        <div className="spacer" />
        <div className="tabs" role="tablist">
          <button role="tab" aria-selected={view === 'library'} onClick={() => setView('library')}>
            Library
          </button>
          <button role="tab" aria-selected={view === 'voices'} onClick={() => setView('voices')}>
            Voices
          </button>
          <button role="tab" aria-selected={view === 'settings'} onClick={() => setView('settings')}
                  title="Settings" style={{ display: 'flex', gap: 6 }}>
            <IcGear />
          </button>
        </div>
      </div>
      <div className="main">
        {view === 'library' && <Library onOpen={setBook} settings={settings} onGoVoices={() => setView('voices')} />}
        {view === 'voices' && <Voices settings={settings} patch={patch} />}
        {view === 'settings' && <SettingsView settings={settings} patch={patch} />}
      </div>
    </div>
  );
}

export { IcMic };
