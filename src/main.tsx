import { createRoot } from 'react-dom/client';
import { App } from './App';
import './app.css';

// Dev-only handle so the end-to-end tests can drive the engine directly.
if (import.meta.env.DEV) {
  void (async () => {
    const [{ engine }, { player }, dbmod, imp] = await Promise.all([
      import('./lib/tts/engine'), import('./lib/audio/player'),
      import('./lib/db'), import('./lib/import'),
    ]);
    (window as unknown as Record<string, unknown>).__lector = { engine, player, ...dbmod, ...imp };
  })();
}

createRoot(document.getElementById('root')!).render(<App />);

// register the offline service worker (production builds only)
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    // relative, so it also works from a sub-path; harmless where the
    // environment forbids service workers (a sandboxed frame)
    navigator.serviceWorker.register(new URL('sw.js', document.baseURI)).catch(() => {});
  });
}
