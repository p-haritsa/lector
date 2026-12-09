// Checks the DEPLOYED site, not a local build: that GitHub Pages is serving this
// version, that the service worker still wins COOP/COEP on a host that cannot
// set headers, and that a voice can be auditioned before any model download.
//
//   node tests/live.cjs [url]
//
const { chromium } = require('playwright');
const URL = process.argv[2] || 'https://p-haritsa.github.io/lector/';
const ok = [], bad = [];
const check = (n, pass, note) => {
  (pass ? ok : bad).push(n);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${n}${note ? '  — ' + note : ''}`);
};

(async () => {
  const b = await chromium.launch({ args: ['--no-sandbox'] });
  const ctx = await b.newContext();
  const errs = [];
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push(String(e)));

  await p.goto(URL, { waitUntil: 'load', timeout: 60000 });
  check('live site loads', await p.locator('.brand').count() > 0);

  // the service worker has to install, then a reload puts the page under it
  await p.waitForFunction(() => navigator.serviceWorker.controller
    || navigator.serviceWorker.ready.then(() => true), null, { timeout: 60000 });
  await p.waitForTimeout(2500);
  await p.reload({ waitUntil: 'load' });
  const iso = await p.evaluate(() => self.crossOriginIsolated);
  check('crossOriginIsolated on the live host (service worker headers)', iso === true, `iso=${iso}`);

  // this build's marker: the Kokoro section and its sample previews
  await p.click('text=Voices');
  await p.waitForTimeout(1200);
  const txt = await p.evaluate(() => document.body.innerText);
  check('Voices tab offers the natural (Kokoro) voices', /Natural voices/i.test(txt));
  check('Voices tab still offers the lightweight (Piper) voices', /Lightweight voices/i.test(txt));
  check('featured voices are American and British', /American/i.test(txt) && /British/i.test(txt));
  check('no raw engine ids leak into the UI', !/kokoro:/.test(txt), (txt.match(/kokoro:\S+/) || [''])[0]);

  // One group shows at a time, trimmed to the recommended voices, so the list
  // opens short rather than dumping all 54. Assert the real shape, not "all".
  const nListen = () => p.locator('button:has-text("Listen")').count();
  const us = await nListen();
  check('American voices listed, trimmed to the recommended ones', us === 9, `${us} rows`);

  const sel = p.locator('select').first();
  await sel.selectOption('gb');
  await p.waitForTimeout(400);
  const gb = await nListen();
  check('switching the group lists the British voices', gb === 2, `${gb} rows`);

  await sel.selectOption('us');
  await p.waitForTimeout(300);
  const more = p.locator('button:has-text("Show all"), button:has-text("show all")').first();
  if (await more.count()) {
    await more.click();
    await p.waitForTimeout(400);
    const all = await nListen();
    check('expanding shows every American voice', all === 20, `${all} of 20`);
  } else {
    check('expanding shows every American voice', false, 'no show-all control found');
  }

  // a preview must actually fetch and play a bundled sample
  const played = await p.evaluate(async () => {
    const r = await fetch('samples/af_heart.mp3');
    if (!r.ok) return 'fetch ' + r.status;
    const a = new Audio(URL.createObjectURL(await r.blob()));
    await a.play().catch(e => { throw e; });
    await new Promise(z => setTimeout(z, 700));
    return a.currentTime > 0.2 ? 'played ' + a.currentTime.toFixed(2) + 's' : 'silent';
  }).catch(e => 'threw ' + e.message);
  check('a bundled voice sample plays before any model download', /^played/.test(played), played);

  // all 54 samples really shipped
  const missing = await p.evaluate(async (ids) => {
    const out = [];
    for (const id of ids) {
      const r = await fetch('samples/' + id + '.mp3', { method: 'GET' });
      if (!r.ok) out.push(id);
    }
    return out;
  }, require('fs').readdirSync(require('path').join(__dirname, '..', 'public', 'samples')).map(f => f.replace('.mp3', '')));
  check('all 54 preview samples are served', missing.length === 0, missing.join(',') || '54/54');

  check('no page errors', errs.length === 0, errs.slice(0, 2).join(' | '));

  console.log(`\n==== ${ok.length} passed, ${bad.length} failed ====`);
  if (bad.length) console.log('failed:', bad.join(', '));
  await b.close();
  process.exit(bad.length ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
