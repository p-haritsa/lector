const { chromium } = require('playwright');
const fs = require('fs');
const BASE = 'http://localhost:4190';
const FIX = require('path').join(__dirname, '..', 'test-assets') + '/';
const ok = [], bad = [];
const check = (n, c, d = '') => { (c ? ok : bad).push(n); console.log(`${c ? 'PASS' : 'FAIL'}  ${n}${d ? '  — ' + d : ''}`); };

(async () => {
  const b = await chromium.launch({ args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'] });
  const ctx = await b.newContext();
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));

  // ---- 1. first visit on a host with no special headers ----
  await p.goto(BASE, { waitUntil: 'load' });
  const isoBefore = await p.evaluate(() => self.crossOriginIsolated);
  check('production app loads on a plain static host',
        await p.waitForSelector('.brand', { timeout: 25000 }).then(() => true).catch(() => false));
  console.log(`      crossOriginIsolated on first load: ${isoBefore} (expected false — no server headers)`);

  await p.waitForFunction(() => navigator.serviceWorker.controller !== null || navigator.serviceWorker.ready,
    null, { timeout: 30000 });
  await p.evaluate(() => navigator.serviceWorker.ready);
  check('service worker installs', await p.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())));

  // ---- 2. reload: the SW should now be supplying the isolation headers ----
  await p.reload({ waitUntil: 'load' });
  await p.waitForTimeout(1500);
  const isoAfter = await p.evaluate(() => self.crossOriginIsolated);
  check('service worker enables WASM threads on a host that cannot set headers', isoAfter,
        `crossOriginIsolated=${isoAfter}`);

  // Everything the worker claims to pre-cache must actually be in the cache.
  // A precache list naming a file that is not in the build fails silently —
  // install still succeeds — and only shows up as broken synthesis offline.
  const precache = await p.evaluate(async () => {
    const names = await caches.keys();
    const c = await caches.open(names[0]);
    const have = (await c.keys()).map((r) => new URL(r.url).pathname);
    const sw = await fetch('sw.js').then((r) => r.text());
    const core = sw.split('const CORE = [')[1].split('].map(at)')[0];
    const want = [...core.matchAll(/'([^']+)'/g)].map((m) => m[1])
      .filter((x) => x !== './');
    return {
      cacheName: names[0],
      missing: want.filter((w) => !have.some((h) => h.endsWith(w.replace(/^\.\//, '')))),
      want: want.length,
    };
  });
  check('everything the service worker pre-caches is really in the cache',
        precache.missing.length === 0,
        precache.missing.length ? precache.missing.join(', ') : `${precache.want} entries`);

  // ---- 3. set the app up while still online ----
  await p.waitForFunction(() => !!document.querySelector('input[type=file]'), null, { timeout: 15000 });
  await p.evaluate(async () => {
    const [model, cfg] = await Promise.all([
      fetch('/dev-models/en_US-amy-medium.onnx').then(r => r.arrayBuffer()),
      fetch('/dev-models/en_US-amy-medium.onnx.json').then(r => r.json()),
    ]);
    // Open whatever version the app created, rather than naming one here: a
    // schema bump in the app would otherwise fail this with a VersionError.
    // The app opens the database lazily, so wait for its stores to exist
    // instead of racing it and creating an empty one by accident.
    const open = () => new Promise((res, rej) => {
      const r = indexedDB.open('lector');
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    });
    let db = await open();
    for (let i = 0; i < 100 && !db.objectStoreNames.contains('voices'); i++) {
      db.close();
      await new Promise((r) => setTimeout(r, 100));
      db = await open();
    }
    if (!db.objectStoreNames.contains('voices')) {
      throw new Error('app never created its database');
    }
    await new Promise((res, rej) => {
      const tx = db.transaction(['voices', 'settings'], 'readwrite');
      // Written with no `engine` field and a raw ArrayBuffer model, exactly as
      // a build before the Kokoro engine would have left it: this also checks
      // that such records still load.
      tx.objectStore('voices').put({ id: 'en_US-amy-medium', name: 'amy', language: 'English (US)',
        quality: 'medium', bytes: model.byteLength, model, config: cfg, addedAt: Date.now() });
      tx.objectStore('settings').put({ key: 'settings', voiceId: 'en_US-amy-medium', rate: 1,
        theme: 'dark', threads: 0, fontScale: 1, autoScroll: true, skipHeadings: false });
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  });
  await p.reload({ waitUntil: 'load' });
  await p.setInputFiles('input[type=file]', FIX + 'cartographers-error.epub');
  await p.waitForSelector('.card .t', { timeout: 60000 });
  check('book imports in the production build', true);

  await p.click('.card .t');
  await p.waitForSelector('.prose .s', { timeout: 20000 });
  await p.click('.player .play');
  const playedOnline = await p.waitForFunction(
    () => { const a = document.querySelector('audio'); return a && a.currentTime > 0.5 && !a.paused; },
    null, { timeout: 120000 }).then(() => true).catch(() => false);
  check('plays while online', playedOnline);
  await p.click('.player .play'); // pause

  // let a few more sentences render, then note how many exist
  await p.waitForTimeout(4000);
  const before = await p.evaluate(async () => {
    // No version: the app owns the schema, and asking for an older one than it
    // has raises VersionError. onerror must be wired or that error is silent and
    // this promise simply never settles.
    const db = await new Promise((res, rej) => { const q = indexedDB.open('lector');
      q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    return new Promise(r => { const t = db.transaction('audio').objectStore('audio').count(); t.onsuccess = () => r(t.result); });
  });
  console.log(`      cached clips before going offline: ${before}`);

  // ---- 4. KILL THE NETWORK ----
  await ctx.setOffline(true);
  // Prove the network really is dead: a cross-origin request the service worker
  // does not intercept must fail. (A same-origin request still succeeds — that
  // is the service worker's cache answering, which is the point.)
  const crossOrigin = await p.evaluate(() =>
    fetch('https://huggingface.co/robots.txt', { mode: 'no-cors' })
      .then(() => 'REACHED').catch(() => 'blocked'));
  const sameOrigin = await p.evaluate(() =>
    fetch('/index.html').then(() => 'served from cache').catch(() => 'failed'));
  check('network is genuinely offline (cross-origin blocked)', crossOrigin === 'blocked', crossOrigin);
  check('same-origin assets still served by the service worker', sameOrigin === 'served from cache', sameOrigin);

  await p.reload({ waitUntil: 'load' });
  const bootedOffline = await p.waitForSelector('.brand', { timeout: 25000 })
    .then(() => true).catch(() => false);
  check('app still loads with the network off', bootedOffline);
  const isoOffline = await p.evaluate(() => self.crossOriginIsolated);
  check('WASM threads still available offline', isoOffline);

  await p.waitForSelector('.card .t', { timeout: 20000 });
  await p.click('.card .t');
  await p.waitForSelector('.prose .s', { timeout: 20000 });
  check('library and book text available offline', (await p.locator('.prose .s').count()) > 5);

  // jump to the far end of the book: this audio has NOT been rendered yet,
  // so it can only be produced by synthesising offline
  const total = await p.locator('.prose .s').count();
  const target = total - 1;
  await p.locator('.prose .s').nth(target).click();
  const synthOffline = await p.waitForFunction(
    () => { const a = document.querySelector('audio'); return a && a.currentTime > 0.5 && !a.paused; },
    null, { timeout: 180000 }).then(() => true).catch(() => false);
  check('synthesises BRAND NEW speech with the network off', synthOffline, `sentence ${target} of ${total}`);

  const after = await p.evaluate(async () => {
    // No version: the app owns the schema, and asking for an older one than it
    // has raises VersionError. onerror must be wired or that error is silent and
    // this promise simply never settles.
    const db = await new Promise((res, rej) => { const q = indexedDB.open('lector');
      q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
    const n = await new Promise(r => { const t = db.transaction('audio').objectStore('audio').count(); t.onsuccess = () => r(t.result); });
    const a = document.querySelector('audio');
    return { clips: n, t: a?.currentTime, dur: a?.duration };
  });
  console.log(`      clips after offline synthesis: ${after.clips} (was ${before}), playing ${after.t?.toFixed(1)}/${after.dur?.toFixed(1)}s`);
  check('new audio was genuinely created offline', after.clips > before, `${before} -> ${after.clips}`);

  await ctx.setOffline(false);
  const errReal = errs.filter(e => !/ERR_INTERNET_DISCONNECTED|Failed to fetch|NetworkError/i.test(e));
  check('no unexpected page errors', errReal.length === 0, errReal.slice(0, 2).join(' | '));

  console.log(`\n==== ${ok.length} passed, ${bad.length} failed ====`);
  if (bad.length) console.log('failed:', bad.join(', '));
  await b.close();
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
