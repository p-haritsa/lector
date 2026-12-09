const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.BASE || 'http://localhost:5180';
const FIX = require('path').join(__dirname, '..', 'test-assets') + '/';
const log = (...a) => console.log(...a);
const ok = [], bad = [];
const check = (name, cond, detail = '') => {
  (cond ? ok : bad).push(name);
  log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

(async () => {
  const b = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext();
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', e => errors.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 200)); });

  await p.goto(BASE, { waitUntil: 'networkidle' });
  await p.waitForFunction('window.__lector', null, { timeout: 30000 });
  check('app boots, dev handle present', true);
  check('cross-origin isolated (wasm threads available)', await p.evaluate(() => self.crossOriginIsolated));

  // ---- side-load the voice (the fully-offline path) ----
  const t0 = Date.now();
  const voiceId = await p.evaluate(async () => {
    const L = window.__lector;
    const [model, cfg] = await Promise.all([
      fetch('/dev-models/en_US-amy-medium.onnx').then(r => r.arrayBuffer()),
      fetch('/dev-models/en_US-amy-medium.onnx.json').then(r => r.json()),
    ]);
    await L.engine.importVoice('en_US-amy-medium', model, cfg, 'amy', 'English (US)', 'medium');
    await L.saveSettings({ voiceId: 'en_US-amy-medium' });
    return (await L.engine.storedVoices()).map(v => v.id).join(',');
  });
  check('voice side-loaded from file into IndexedDB', voiceId === 'en_US-amy-medium', voiceId);
  log(`      (${Date.now() - t0}ms)`);

  // ---- import the PDF through the real UI ----
  await p.reload({ waitUntil: 'networkidle' });
  await p.waitForFunction('window.__lector', null, { timeout: 30000 });
  await p.setInputFiles('input[type=file]', FIX + 'the-lighthouse.pdf');
  await p.waitForSelector('.card .t', { timeout: 90000 });

  const pdfBook = await p.evaluate(async () => {
    const L = window.__lector;
    const books = await L.listBooks();
    const bk = books[0];
    const sents = await L.getSentences(bk.id);
    return { title: bk.title, author: bk.author, chapters: bk.chapters.map(c => c.title),
             n: bk.sentenceCount, words: bk.wordCount, first: sents[0]?.text,
             all: sents.map(s => s.text) };
  });
  log('      PDF chapters:', JSON.stringify(pdfBook.chapters));
  log('      PDF sentences:', pdfBook.n, '| words:', pdfBook.words);
  check('PDF imported with sentences', pdfBook.n > 8, `${pdfBook.n} sentences`);
  check('PDF chapter titles detected', pdfBook.chapters.some(c => /Chapter One/i.test(c)),
        JSON.stringify(pdfBook.chapters.slice(0, 4)));
  const joined = pdfBook.all.join(' ');
  // the fixture deliberately reuses the header's words in the prose, so match
  // the header's own distinctive shape rather than the phrase
  check('running header removed from PDF text',
        !/A\. FINCH/.test(joined) && !pdfBook.all.some(s => /^THE LONG PATIENCE/i.test(s.trim())),
        (joined.match(/[^.]*A\. FINCH[^.]*/) || ['clean'])[0]);
  check('page numbers removed from PDF text', !/\s\d{1,2}\s*$/.test(pdfBook.all.at(-1) || 'x'));
  check('hyphenation across lines repaired', /unfashionable/.test(joined),
        (joined.match(/unfash\S*/) || ['not found'])[0]);
  check('"$4.50" not split into a sentence', !pdfBook.all.some(s => /^\s*50/.test(s)));
  check('abbreviation "Dr." does not end a sentence', !pdfBook.all.some(s => /\bDr\.$/.test(s.trim())));
  check('"Dr. Aldous Finch" intact in one sentence', pdfBook.all.some(s => /Dr\. Aldous Finch/.test(s)));
  check('"Prof." does not end a sentence', !pdfBook.all.some(s => /\bProf\.$/.test(s.trim())));
  check('letter-spaced glyph runs joined, not "T HE LON G"', !/T HE|LON G|FI N CH/.test(joined),
        (joined.match(/T HE[^"]{0,24}/) || ['clean'])[0]);
  check('short complete sentence kept separate', pdfBook.all.includes('Nobody had asked it to.'),
        JSON.stringify(pdfBook.all.filter(s => /Nobody had asked/.test(s))));
  check('"1927" / dates intact', /1927/.test(joined));

  // ---- import the EPUB ----
  await p.setInputFiles('input[type=file]', FIX + 'cartographers-error.epub');
  await p.waitForFunction('document.querySelectorAll(".card .t").length >= 2', null, { timeout: 60000 });
  const epub = await p.evaluate(async () => {
    const L = window.__lector;
    const bk = (await L.listBooks()).find(x => x.source === 'epub');
    const sents = await L.getSentences(bk.id);
    return { title: bk.title, author: bk.author, chapters: bk.chapters.map(c => c.title),
             n: bk.sentenceCount, all: sents.map(s => s.text), id: bk.id };
  });
  log('      EPUB:', epub.title, '/', epub.author);
  log('      EPUB chapters:', JSON.stringify(epub.chapters));
  check('EPUB metadata read', epub.title === "The Cartographer's Error" && epub.author === 'Eleanor Vance',
        `${epub.title} / ${epub.author}`);
  check('EPUB chapters from nav document', epub.chapters.length === 3, JSON.stringify(epub.chapters));
  const ej = epub.all.join(' ');
  check('EPUB footnote marker stripped', !/attributed, incorrectly/.test(ej));
  check('EPUB smart quotes normalised', !/[‘’“”]/.test(ej));
  check('EPUB blockquote text kept', /land is correct/.test(ej));
  check('EPUB short sentence kept separate', epub.all.includes('Two returned.'),
        JSON.stringify(epub.all.filter(s => /returned/.test(s))));

  fs.writeFileSync('/tmp/claude-0/s/101875355155/scratchpad/extracted.json',
    JSON.stringify({ pdf: pdfBook.all, epub: epub.all }, null, 1));

  // ---- open the book and play ----
  await p.click('.card .t');
  await p.waitForSelector('.prose .s', { timeout: 30000 });
  check('reader renders sentences', (await p.locator('.prose .s').count()) > 5);

  await p.click('.player .play');
  // wait for real audio to start moving
  const started = await p.waitForFunction(
    () => { const a = document.querySelector('audio'); return !!a && a.currentTime > 0.4 && !a.paused; },
    null, { timeout: 90000 }).then(() => true).catch(() => false);
  check('playback actually starts', started);

  const after = await p.evaluate(async () => {
    const a = document.querySelector('audio');
    await new Promise(r => setTimeout(r, 6000));
    const L = window.__lector;
    return { t: a?.currentTime, dur: a?.duration, paused: a?.paused,
             sentence: L.player.state.sentence, rate: a?.playbackRate,
             highlighted: document.querySelectorAll('.s.cur').length,
             highlightText: document.querySelector('.s.cur')?.textContent?.trim().slice(0, 70),
             stats: L.engine.stats };
  });
  log('      after 6s:', JSON.stringify(after));
  check('audio advances', (after.t ?? 0) > 1.5, `currentTime=${after.t?.toFixed(2)}s of ${after.dur?.toFixed(1)}s`);
  check('exactly one sentence highlighted', after.highlighted === 1, `highlighted=${after.highlighted}`);
  check('highlight follows the audio', !!after.highlightText, after.highlightText);
  check('render faster than realtime',
        after.stats.audioSec > 0 && after.stats.ms / 1000 < after.stats.audioSec,
        `${(after.stats.ms / 1000).toFixed(1)}s compute for ${after.stats.audioSec.toFixed(1)}s audio ` +
        `(${(after.stats.ms / 1000 / after.stats.audioSec).toFixed(2)}x RTF)`);

  // ---- seek by clicking a later sentence ----
  const target = Math.min(6, (await p.locator('.prose .s').count()) - 1);
  await p.locator('.prose .s').nth(target).click();
  const seeked = await p.waitForFunction(
    (i) => window.__lector.player.state.sentence === i, target, { timeout: 120000 },
  ).then(() => true).catch(() => false);
  check('click-to-seek jumps to that sentence', seeked, `sentence ${target}`);

  // ---- speed change ----
  await p.selectOption('.player select', '1.5');
  const rate = await p.evaluate(() => document.querySelector('audio')?.playbackRate);
  check('speed control applies instantly', rate === 1.5, `playbackRate=${rate}`);

  // ---- pause ----
  await p.click('.player .play');
  await p.waitForTimeout(600);
  check('pause works', await p.evaluate(() => document.querySelector('audio')?.paused));

  // ---- a play that is still WAITING for synthesis must be stoppable ----
  // While a sentence is being synthesised `playing` is false, so toggle() fell
  // through to resume() and started the very same wait again: on a slow voice
  // the button span forever with no way to stop it. Driven through the real
  // button, so the control path is what is tested, not just the method.
  const stopWait = await p.evaluate(async () => {
    const pl = window.__lector.player;
    pl.pause();
    pl.patch({ waiting: true });              // the pending-play state
    // React re-renders asynchronously; one frame is not enough to read the DOM.
    await new Promise((r) => setTimeout(r, 200));
    const btn = document.querySelector('.player .play');
    const looksLikeAControl = !btn.disabled && btn.classList.contains('busy');
    btn.click();
    await new Promise((r) => setTimeout(r, 300));
    return { looksLikeAControl, waiting: pl.state.waiting, playing: pl.state.playing };
  });
  check('the button is a live control while waiting, not a bare spinner',
        stopWait.looksLikeAControl);
  check('a play still waiting for synthesis can be stopped',
        stopWait.waiting === false && stopWait.playing === false,
        `waiting=${stopWait.waiting} playing=${stopWait.playing}`);

  // ---- chapter drawer ----
  await p.click('.reader-head .icon-btn:nth-of-type(2)');
  await p.waitForSelector('.drawer', { timeout: 10000 });
  const chCount = await p.locator('.drawer .list button').count();
  check('chapter drawer lists chapters', chCount >= 3, `${chCount} entries`);

  // ---- persistence across reload ----
  const sentenceBefore = await p.evaluate(() => window.__lector.player.state.sentence);
  await p.waitForTimeout(2000);
  await p.reload({ waitUntil: 'networkidle' });
  await p.waitForFunction('window.__lector', null, { timeout: 30000 });
  const persisted = await p.evaluate(async () => {
    const L = window.__lector;
    const books = await L.listBooks();
    const bk = books.find(x => x.progress.sentence > 0);
    const d = await L.db();
    return { progress: bk?.progress?.sentence ?? -1, audioRows: await d.count('audio'),
             voices: await d.count('voices'), books: books.length };
  });
  log('      persisted:', JSON.stringify(persisted));
  check('progress survives reload', persisted.progress > 0, `sentence ${persisted.progress} (was ${sentenceBefore})`);
  check('cached audio survives reload', persisted.audioRows > 3, `${persisted.audioRows} clips`);
  check('voice survives reload', persisted.voices === 1);

  // Offline behaviour depends on the service worker, which only exists in a
  // production build -> covered by offline.cjs, not here.

  // ---- export a chapter to WAV ----
  const exported = await p.evaluate(async () => {
    const L = window.__lector;
    const bk = (await L.listBooks())[0];
    const d = await L.db();
    const blobs = [];
    for (let i = 0; i < 40; i++) {
      const r = await d.get('audio', L.aKey(bk.id, 'en_US-amy-medium', i));
      if (r) blobs.push(r.wav);
    }
    if (!blobs.length) return null;
    const { concatWavs } = await import('/src/lib/audio/wav.ts');
    const { blob, duration, offsets } = await concatWavs(blobs);
    const buf = new Uint8Array(await blob.arrayBuffer());
    let s = ''; for (let i = 0; i < buf.length; i++) s += String.fromCharCode(buf[i]);
    return { b64: btoa(s), duration, parts: offsets.length };
  });
  if (exported) {
    fs.writeFileSync('/tmp/claude-0/s/101875355155/scratchpad/chapter-export.wav', Buffer.from(exported.b64, 'base64'));
    check('chapter exports as a joined WAV', exported.duration > 2,
          `${exported.parts} sentences, ${exported.duration.toFixed(1)}s`);
  } else check('chapter exports as a joined WAV', false, 'nothing cached');

  const realErrors = errors.filter(e => !/favicon|sw\.js|ServiceWorker|ERR_INTERNET_DISCONNECTED|Failed to fetch/i.test(e));
  check('no unexpected console errors', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));

  log(`\n==== ${ok.length} passed, ${bad.length} failed ====`);
  if (bad.length) log('failed:', bad.join(', '));
  await b.close();
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error('HARNESS CRASH', e); process.exit(2); });
