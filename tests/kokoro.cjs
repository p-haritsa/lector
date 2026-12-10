/**
 * Kokoro engine checks, against a dev server on BASE.
 *
 * Downloads the 156 MB model once per run, so it is slow; it is the only way to
 * prove the whole path, from the espeak-ng phoneme vocabulary through the
 * shared-model storage to audio a person could listen to.
 */
const { chromium } = require('playwright');
const BASE = process.env.BASE || 'http://localhost:5173';
const ok = [], bad = [];
const check = (n, c, d = '') => {
  (c ? ok : bad).push(n);
  console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`);
};

(async () => {
  const b = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext();
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error') errs.push('console: ' + m.text().slice(0, 200)); });

  await p.goto(BASE, { waitUntil: 'networkidle' });
  await p.waitForFunction('window.__lector', null, { timeout: 30000 });

  // ---- catalogue sanity, before anything is downloaded ----
  const cat = await p.evaluate(async () => {
    const { KOKORO_VOICES, KOKORO_VOCAB, KOKORO_MODEL } = await import('/src/lib/tts/kokoro.ts');
    return {
      n: KOKORO_VOICES.length,
      vocab: Object.keys(KOKORO_VOCAB).length,
      rec: KOKORO_VOICES.filter((v) => v.rec).map((v) => v.id),
      firstFive: KOKORO_VOICES.slice(0, 5).map((v) => v.id),
      unsupported: KOKORO_VOICES.filter((v) => v.support === 'unsupported').map((v) => v.id),
      dupes: KOKORO_VOICES.length - new Set(KOKORO_VOICES.map((v) => v.id)).size,
      modelBytes: KOKORO_MODEL.bytes,
    };
  });
  check('54 voices in the catalogue, no duplicates', cat.n === 54 && cat.dupes === 0, `${cat.n} voices`);
  check('115-token vocabulary', cat.vocab === 115, String(cat.vocab));
  check('American voices lead the list', cat.firstFive.every((id) => id.startsWith('a')),
        cat.firstFive.join(','));
  // Mandarin loses its tones through espeak-ng, and Japanese comes out roughly
  // three times too long; both are labelled rather than shipped as working.
  check('Mandarin and Japanese voices are flagged, not silently shipped',
        cat.unsupported.length === 13
          && cat.unsupported.every((id) => id.startsWith('z') || id.startsWith('j')),
        cat.unsupported.join(','));

  // ---- phoneme coverage: the claim the whole engine rests on ----
  const cover = await p.evaluate(async () => {
    const { KOKORO_VOCAB } = await import('/src/lib/tts/kokoro.ts');
    const createPiperPhonemize = (await import('/src/vendor/piper_phonemize.js')).default;
    const text = [
      'The lighthouse keeper had not spoken to anyone in nine weeks.',
      'Dr. Finch paid $4.50 in 1927, and the judge thought it measured well.',
      'He hung the ring on a long string; singing, banging, clanging.',
      'Oil, boy, how now brown cow, fair air there, poor cure tour.',
    ];
    const out = {};
    for (const lang of ['en-us', 'en-gb-x-rp']) {
      const lines = [];
      const mod = await createPiperPhonemize({
        print: (l) => lines.push(l), printErr: () => {},
        locateFile: (f) => new URL('piper/' + (f.endsWith('.data') ? f + '.wasm' : f), document.baseURI).href,
      });
      try {
        mod.callMain(['-l', lang, '--input', JSON.stringify(text.map((t) => ({ text: t }))),
                      '--espeak_data', '/espeak-ng-data']);
      } catch { /* emscripten throws its exit status */ }
      const seen = new Set();
      for (const l of lines) {
        try { for (const ph of JSON.parse(l).phonemes) seen.add(ph); } catch { /* not JSON */ }
      }
      out[lang] = [...seen].filter((ph) => KOKORO_VOCAB[ph] === undefined);
    }
    return out;
  });
  check('every en-us phoneme maps to a Kokoro token', cover['en-us'].length === 0,
        JSON.stringify(cover['en-us']));
  check('every en-gb-x-rp phoneme maps to a Kokoro token', cover['en-gb-x-rp'].length === 0,
        JSON.stringify(cover['en-gb-x-rp']));

  // ---- download: model stored once, voices stay small ----
  const t0 = Date.now();
  const dl = await p.evaluate(async () => {
    const L = window.__lector;
    await L.engine.downloadKokoroVoice('af_heart');
    const before = await L.engine.storedVoices();
    await L.engine.downloadKokoroVoice('bm_george');
    const after = await L.engine.storedVoices();
    return {
      modelReady: await L.engine.kokoroModelReady(),
      first: before.find((v) => v.id === 'kokoro:af_heart'),
      all: after.filter((v) => v.engine === 'kokoro').map((v) => ({ id: v.id, bytes: v.bytes })),
    };
  });
  console.log(`      (download ${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  check('shared model stored', dl.modelReady);
  check('two voices installed', dl.all.length === 2, JSON.stringify(dl.all.map((v) => v.id)));
  check('a voice is the style vector only, not a copy of the model',
        dl.all.every((v) => v.bytes === 522240), JSON.stringify(dl.all));

  // ---- the model is kept once, not per voice ----
  const stores = await p.evaluate(async () => {
    const d = await window.__lector.db();
    const models = await d.getAll('models');
    return { count: models.length, bytes: models.map((m) => m.bytes), isBlob: models.map((m) => m.model instanceof Blob) };
  });
  check('exactly one stored model for both voices', stores.count === 1, JSON.stringify(stores));
  check('model is stored as a Blob (ArrayBuffers over ~127 MB abort)',
        stores.isBlob.every(Boolean), JSON.stringify(stores.isBlob));

  // ---- synthesis ----
  const syn = await p.evaluate(async () => {
    const L = window.__lector;
    await L.engine.useVoice('kokoro:af_heart');
    const texts = [
      'The lighthouse keeper had not spoken to anyone in nine weeks, and found, to his surprise, that he did not miss it.',
      'Two returned.',
      'Chapter One',
    ];
    await L.engine.render('k-book', 'kokoro:af_heart', texts.map((text, index) => ({ index, text })));
    const st = await L.audioStats('k-book', 'kokoro:af_heart');
    const d = await L.db();
    const rows = await Promise.all([0, 1, 2].map((i) => d.get('audio', L.aKey('k-book', 'kokoro:af_heart', i))));
    // read the rate straight out of the WAV header
    const head = new DataView(await rows[0].wav.slice(0, 44).arrayBuffer());
    // Is there actually SOUND in there? A clip of the right length and header
    // full of zeros passes every other check here and cannot be heard, which
    // is exactly how a silent model build shipped.
    const level = [];
    for (const r of rows) {
      // A render the worker refused stores nothing: report it, do not crash.
      if (!r) { level.push({ nzPct: 0, peak: 0, rms: 0, missing: true }); continue; }
      const dv = new DataView(await r.wav.arrayBuffer());
      let nz = 0, n = 0, peak = 0, sum = 0;
      for (let o = 44; o + 1 < dv.byteLength; o += 2) {
        const v = dv.getInt16(o, true) / 32768;
        n++; sum += v * v;
        if (v !== 0) nz++;
        if (Math.abs(v) > peak) peak = Math.abs(v);
      }
      level.push({ nzPct: +(100 * nz / n).toFixed(1), peak: +peak.toFixed(3),
                   rms: +Math.sqrt(sum / n).toFixed(4) });
    }
    return {
      count: st.count, duration: st.duration, backend: L.engine.backend,
      rate: head.getUint32(24, true), level,
      durations: rows.map((r) => (r ? Number(r.duration.toFixed(2)) : null)),
      stats: L.engine.stats,
    };
  });
  check('all three sentences synthesised', syn.count === 3, `${syn.count}`);
  check('24 kHz in the WAV header', syn.rate === 24000, String(syn.rate));
  check('a short sentence produces short audio, not a degenerate clip',
        syn.durations[1] !== null && syn.durations[1] > 0.3 && syn.durations[1] < 2.5,
        `"Two returned." = ${syn.durations[1]}s`);
  check('silence trimmed: a 2-word clip is under a second of padding',
        syn.durations[2] !== null && syn.durations[2] < 1.6,
        `"Chapter One" = ${syn.durations[2]}s`);
  // The checks that would have caught the silent fp16 build.
  check('every clip carries actual sound, not zeros',
        syn.level.every((l) => l.nzPct > 50 && l.rms > 0.01),
        JSON.stringify(syn.level.map((l) => `${l.nzPct}% rms ${l.rms}`)));
  check('speech sits at a sane level, not inaudible and not clipped',
        syn.level.every((l) => l.peak > 0.05 && l.peak <= 1.0),
        JSON.stringify(syn.level.map((l) => l.peak)));
  const rt = (syn.stats.ms / 1000) / syn.duration;
  console.log(`      backend=${syn.backend}  ${syn.duration.toFixed(1)}s audio  ${rt.toFixed(2)}x realtime`);
  console.log(`      clip durations: ${JSON.stringify(syn.durations)}`);

  // ---- switching voices must not re-send the model ----
  const swap = await p.evaluate(async () => {
    const L = window.__lector;
    const t = performance.now();
    await L.engine.useVoice('kokoro:bm_george');
    const ms = performance.now() - t;
    await L.engine.render('k-book2', 'kokoro:bm_george', [{ index: 0, text: 'A different voice entirely.' }]);
    const st = await L.audioStats('k-book2', 'kokoro:bm_george');
    return { ms, count: st.count };
  });
  check('second voice renders', swap.count === 1);
  check('switching voice reuses the loaded model (fast swap)', swap.ms < 2500,
        `${swap.ms.toFixed(0)}ms`);

  // ---- deleting the last Kokoro voice reclaims the shared model ----
  const del = await p.evaluate(async () => {
    const L = window.__lector;
    await L.engine.deleteVoice('kokoro:af_heart');
    const afterOne = await L.engine.kokoroModelReady();
    await L.engine.deleteVoice('kokoro:bm_george');
    const afterBoth = await L.engine.kokoroModelReady();
    return { afterOne, afterBoth };
  });
  // ---- a voice installed against the superseded model ----
  // The silent fp16 build is still on disk for anyone who installed a voice
  // before it was replaced, and setVoice reads the model id off the VOICE, so
  // without this it would go on using it and stay silent.
  const stale = await p.evaluate(async () => {
    const L = window.__lector;
    await L.engine.downloadKokoroVoice('am_puck', () => {});
    const d = await L.db();
    const v = await d.get('voices', 'kokoro:am_puck');
    await d.put('voices', { ...v, modelId: 'kokoro-v1.0-fp16' });
    const after = await d.get('voices', 'kokoro:am_puck');
    const flagged = L.engine.kokoroStale(after);
    let refused = null;
    try { await L.engine.useVoice('kokoro:am_puck'); refused = false; }
    catch (e) { refused = String(e.message || e); }
    // and the advertised recovery must work
    await L.engine.downloadKokoroVoice('am_puck', () => {});
    const fixed = await d.get('voices', 'kokoro:am_puck');
    let plays = false;
    try {
      await L.engine.useVoice('kokoro:am_puck');
      await L.engine.render('__u', 'kokoro:am_puck', [{ index: 0, text: 'Two returned.' }], 1);
      const row = await d.get('audio', L.aKey('__u', 'kokoro:am_puck', 0));
      const dv = new DataView(await row.wav.arrayBuffer());
      let nz = 0, n = 0;
      for (let o = 44; o + 1 < dv.byteLength; o += 2) { n++; if (dv.getInt16(o, true) !== 0) nz++; }
      plays = n > 0 && nz / n > 0.5;
      await L.clearAudio('__u');
    } catch (e) { plays = String(e.message || e); }
    return { flagged, refused, stillStale: L.engine.kokoroStale(fixed), plays };
  });
  check('a voice on the superseded model is spotted', stale.flagged === true);
  check('and refused rather than quietly rendering silence',
        typeof stale.refused === 'string' && /update/i.test(stale.refused),
        String(stale.refused).slice(0, 60));
  check('updating the voice clears it and audio comes back',
        stale.stillStale === false && stale.plays === true,
        `stale=${stale.stillStale} plays=${stale.plays}`);

  check('model kept while another voice still needs it', del.afterOne === true);
  check('model reclaimed once the last voice is deleted', del.afterBoth === false);

  console.log('      errors:', errs.length ? '\n        ' + errs.join('\n        ') : '(none)');
  console.log(`\n${ok.length} passed, ${bad.length} failed`);
  if (bad.length) console.log('failed: ' + bad.join('; '));
  await b.close();
  process.exit(bad.length ? 1 : 0);
})();
