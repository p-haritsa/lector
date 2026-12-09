#!/usr/bin/env node
/**
 * Bundle a Piper voice into the app so it needs no download at all.
 *
 *   node tools/bundle-voice.cjs path/to/voice.onnx [outDir]
 *
 * Writes <outDir>/voice/manifest.json plus the model split into parts. Point
 * outDir at `public/` to bake the voice into every build (an Android APK, say),
 * or at a separate folder to publish it only alongside a particular deployment.
 *
 * Splitting exists because some static hosts cap individual file sizes, and
 * parts are named .wasm because some hosts only serve known extensions. The
 * app rejoins them and verifies the total length before use.
 */
const fs = require('fs');
const path = require('path');

const PART_LIMIT = 20 * 1024 * 1024;

const onnx = process.argv[2];
const outDir = path.resolve(process.argv[3] || 'public');
if (!onnx || !fs.existsSync(onnx)) {
  console.error('usage: node tools/bundle-voice.cjs <voice.onnx> [outDir]');
  process.exit(1);
}
const cfgPath = onnx + '.json';
if (!fs.existsSync(cfgPath)) {
  console.error(`missing config: ${cfgPath}`);
  process.exit(1);
}

const id = path.basename(onnx, '.onnx');
const config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
const data = fs.readFileSync(onnx);
const dir = path.join(outDir, 'voice');
fs.mkdirSync(dir, { recursive: true });

const parts = [];
for (let off = 0; off < data.length; off += PART_LIMIT) {
  const name = `${id}.onnx.part${parts.length}.wasm`;
  fs.writeFileSync(path.join(dir, name), data.subarray(off, off + PART_LIMIT));
  parts.push(`voice/${name}`);
}

const [, locale, speaker] = /^([a-z]{2}_[A-Z]{2})-(.+)-(low|medium|high|x_low)$/.exec(id) ?? [];
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
  note: 'Voice model shipped with the app, split into parts to satisfy per-file size limits.',
  voices: [{
    id,
    name: speaker ? speaker.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : id,
    language: locale ?? '',
    quality: id.split('-').pop(),
    bytes: data.length,
    parts,
    config,
  }],
}));

console.log(`bundled ${id}: ${(data.length / 1048576).toFixed(1)} MB in ${parts.length} parts -> ${dir}`);
