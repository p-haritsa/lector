/** Minimal 16-bit PCM WAV helpers. Browsers decode these natively. */

export function encodeWav(pcm: Float32Array, sampleRate: number): ArrayBuffer {
  const bytes = pcm.length * 2;
  const buf = new ArrayBuffer(44 + bytes);
  const dv = new DataView(buf);
  const str = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i));
  };
  str(0, 'RIFF');
  dv.setUint32(4, 36 + bytes, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  dv.setUint32(16, 16, true);
  dv.setUint16(20, 1, true);            // PCM
  dv.setUint16(22, 1, true);            // mono
  dv.setUint32(24, sampleRate, true);
  dv.setUint32(28, sampleRate * 2, true);
  dv.setUint16(32, 2, true);
  dv.setUint16(34, 16, true);
  str(36, 'data');
  dv.setUint32(40, bytes, true);
  let o = 44;
  for (let i = 0; i < pcm.length; i++) {
    const s = pcm[i] < -1 ? -1 : pcm[i] > 1 ? 1 : pcm[i];
    dv.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    o += 2;
  }
  return buf;
}

export interface WavInfo { sampleRate: number; samples: number; dataOffset: number; dataBytes: number; }

export function readWavHeader(buf: ArrayBuffer): WavInfo {
  const dv = new DataView(buf);
  const sampleRate = dv.getUint32(24, true);
  // walk chunks to find 'data' (some encoders insert LIST/fact chunks)
  let off = 12;
  while (off + 8 <= buf.byteLength) {
    const id = String.fromCharCode(dv.getUint8(off), dv.getUint8(off + 1), dv.getUint8(off + 2), dv.getUint8(off + 3));
    const size = dv.getUint32(off + 4, true);
    if (id === 'data') return { sampleRate, samples: size / 2, dataOffset: off + 8, dataBytes: size };
    off += 8 + size + (size % 2);
  }
  throw new Error('WAV data chunk not found');
}

/** Concatenate WAV blobs that share a sample rate into one WAV blob. */
export async function concatWavs(parts: Blob[]): Promise<{ blob: Blob; offsets: number[]; duration: number }> {
  const bufs = await Promise.all(parts.map((p) => p.arrayBuffer()));
  const infos = bufs.map(readWavHeader);
  const sampleRate = infos[0]?.sampleRate ?? 22050;
  // Audio is cached per (book, voice), so a segment never spans two voices and
  // the rates always agree. Checked anyway: joining 22.05 kHz Piper clips to
  // 24 kHz Kokoro ones would play at the wrong speed rather than fail loudly.
  if (infos.some((i) => i.sampleRate !== sampleRate)) {
    throw new Error('cannot join audio recorded at different sample rates');
  }
  const total = infos.reduce((a, i) => a + i.dataBytes, 0);
  const out = new Uint8Array(44 + total);
  // header
  const head = new DataView(out.buffer);
  const str = (off: number, s: string) => { for (let i = 0; i < s.length; i++) head.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); head.setUint32(4, 36 + total, true); str(8, 'WAVE'); str(12, 'fmt ');
  head.setUint32(16, 16, true); head.setUint16(20, 1, true); head.setUint16(22, 1, true);
  head.setUint32(24, sampleRate, true); head.setUint32(28, sampleRate * 2, true);
  head.setUint16(32, 2, true); head.setUint16(34, 16, true); str(36, 'data'); head.setUint32(40, total, true);

  const offsets: number[] = [];
  let pos = 44;
  let t = 0;
  for (let i = 0; i < bufs.length; i++) {
    offsets.push(t);
    out.set(new Uint8Array(bufs[i], infos[i].dataOffset, infos[i].dataBytes), pos);
    pos += infos[i].dataBytes;
    t += infos[i].samples / sampleRate;
  }
  return { blob: new Blob([out.buffer], { type: 'audio/wav' }), offsets, duration: t };
}

export const fmtTime = (sec: number) => {
  if (!isFinite(sec) || sec < 0) sec = 0;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
           : `${m}:${String(s).padStart(2, '0')}`;
};

export const fmtBytes = (b: number) => {
  if (b < 1024) return `${b} B`;
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(0)} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
};
