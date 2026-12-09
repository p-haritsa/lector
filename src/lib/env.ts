/**
 * Where the app is running.
 *
 * Inside a sandboxed preview frame (for example an embedded artifact page) the
 * browser refuses service workers and script-initiated downloads, and the page
 * is not cross-origin isolated, so synthesis runs on one thread. Nothing is
 * broken by that, but the UI should not offer what cannot work.
 */
export const inFrame: boolean = (() => {
  try { return window.self !== window.top; } catch { return true; }
})();

export const canDownloadFiles = !inFrame;

export const offlineInstallAvailable =
  'serviceWorker' in navigator && window.isSecureContext && !inFrame;

export const threadsAvailable = (): boolean => !!self.crossOriginIsolated;
