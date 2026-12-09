/**
 * Voice previews, so nothing large is downloaded on spec.
 *
 * Piper: every voice on the Piper index ships a ~100 KB sample next to its
 * 60–120 MB model, so the sample is streamed from there on demand.
 *
 * Kokoro: all 54 voices share one 156 MB model, so there is nothing to sample
 * from until that is downloaded. Short clips are pre-rendered at build time and
 * bundled with the app instead, which also means previews work offline.
 */
import { VOICE_BASE, voiceById } from './voices';
import { isKokoro, kokoroVoiceName } from './kokoro';

/** Resolved against the document, so the app works at any sub-path. */
const appUrl = (p: string) =>
  new URL(p, typeof document === 'undefined' ? self.location.href : document.baseURI).href;

export function previewUrl(voiceId: string): string | null {
  if (isKokoro(voiceId)) return appUrl(`samples/${kokoroVoiceName(voiceId)}.mp3`);
  const info = voiceById(voiceId);
  return info ? `${VOICE_BASE}/${info.path}/samples/speaker_0.mp3` : null;
}

/** One element for all previews, so a second tap stops the first. */
let el: HTMLAudioElement | null = null;

export function stopPreview() {
  if (el) { el.pause(); el.currentTime = 0; }
}

/**
 * Play a voice's sample. Resolves when it finishes, rejects if it cannot be
 * fetched — the caller shows that as a message rather than failing silently.
 * Samples are cached by the service worker as they are played, so a voice
 * heard once can be heard again offline.
 */
export function playPreview(voiceId: string, rate = 1): Promise<void> {
  const url = previewUrl(voiceId);
  if (!url) return Promise.reject(new Error('No sample for this voice'));
  stopPreview();
  if (!el) {
    el = new Audio();
    el.preload = 'none';
    // Attached, because a detached element is throttled on some mobile browsers.
    el.style.display = 'none';
    document.body.appendChild(el);
  }
  const a = el;
  a.src = url;
  a.playbackRate = rate;
  return new Promise<void>((resolve, reject) => {
    const done = () => { cleanup(); resolve(); };
    const fail = () => { cleanup(); reject(new Error('Sample could not be played')); };
    const cleanup = () => {
      a.removeEventListener('ended', done);
      a.removeEventListener('error', fail);
    };
    a.addEventListener('ended', done);
    a.addEventListener('error', fail);
    a.play().catch(fail);
  });
}
