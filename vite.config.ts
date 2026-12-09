import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Serves ./test-assets at /dev-models in dev *and* preview, so the end-to-end
 * tests can side-load a real voice model and sample books without those large
 * files ever being copied into the production build.
 */
function testAssets(): Plugin {
  const dir = path.resolve(import.meta.dirname, 'test-assets');
  const mw = (req: { url?: string }, res: import('node:http').ServerResponse, next: () => void) => {
    if (!req.url?.startsWith('/dev-models/')) return next();
    const name = decodeURIComponent(req.url.slice('/dev-models/'.length).split('?')[0]);
    const file = path.join(dir, path.basename(name));
    if (!fs.existsSync(file)) return next();
    res.setHeader('Content-Type', file.endsWith('.json') ? 'application/json' : 'application/octet-stream');
    res.setHeader('Content-Length', String(fs.statSync(file).size));
    fs.createReadStream(file).pipe(res);
  };
  return {
    name: 'lector-test-assets',
    configureServer: (s) => { s.middlewares.use(mw); },
    configurePreviewServer: (s) => { s.middlewares.use(mw); },
  };
}

export default defineConfig({
  // relative asset URLs: lets the build run from a web root, a sub-path
  // (GitHub Pages project sites) or a sandboxed frame without changes
  base: './',
  plugins: [react(), testAssets()],
  worker: { format: 'es' },
  server: {
    headers: {
      // Needed for multi-threaded WASM (SharedArrayBuffer).
      // 'credentialless' lets us still fetch voice models cross-origin.
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
  preview: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
    },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
  optimizeDeps: { exclude: ['onnxruntime-web'] },
});
