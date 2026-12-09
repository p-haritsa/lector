import { engine } from './engine';

/**
 * A voice shipped alongside the app itself.
 *
 * Some hosts cap how large a single file may be, so the model is split into
 * parts and rejoined here. This is also the only way to obtain a voice where
 * the page is forbidden from contacting other sites — the parts are the app's
 * own files, so they are always reachable.
 *
 * Builds without a `voice/manifest.json` simply have no bundled voice, and the
 * UI falls back to downloading or side-loading.
 */
export interface BundledVoice {
  id: string;
  name: string;
  language: string;
  quality: string;
  bytes: number;
  parts: string[];
  config: unknown;
}

let cached: BundledVoice[] | null | undefined;

export async function bundledVoices(): Promise<BundledVoice[] | null> {
  if (cached !== undefined) return cached;
  try {
    const res = await fetch(new URL('voice/manifest.json', document.baseURI));
    if (!res.ok) { cached = null; return cached; }
    const data = (await res.json()) as { voices: BundledVoice[] };
    cached = Array.isArray(data?.voices) && data.voices.length ? data.voices : null;
  } catch {
    cached = null;
  }
  return cached;
}

/** Fetch every part, join them, and store the voice locally. */
export async function installBundled(
  v: BundledVoice,
  onProgress?: (loaded: number, total: number) => void,
): Promise<void> {
  const buffers: Uint8Array[] = [];
  let loaded = 0;
  for (const part of v.parts) {
    const res = await fetch(new URL(part, document.baseURI));
    if (!res.ok) throw new Error(`Part ${part} is missing (${res.status})`);
    if (!res.body) {
      const buf = new Uint8Array(await res.arrayBuffer());
      buffers.push(buf);
      loaded += buf.byteLength;
      onProgress?.(loaded, v.bytes);
      continue;
    }
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
      loaded += value.byteLength;
      onProgress?.(loaded, v.bytes);
    }
    const joined = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { joined.set(c, at); at += c.byteLength; }
    buffers.push(joined);
  }

  const total = buffers.reduce((a, b) => a + b.byteLength, 0);
  const model = new Uint8Array(total);
  let off = 0;
  for (const b of buffers) { model.set(b, off); off += b.byteLength; }
  if (v.bytes && total !== v.bytes) {
    throw new Error(`Voice is incomplete: got ${total} bytes, expected ${v.bytes}`);
  }
  await engine.importVoice(v.id, model.buffer, v.config, v.name, v.language, v.quality);
}
