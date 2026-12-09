// The Voices tab once broke on a phone: an installed voice was one flex row of
// icon + name + three buttons, and at 360px the buttons would not shrink, so
// the name column collapsed to one word per line and the actions overlapped the
// text. Nothing failed — it just looked broken — so this suite measures it.
//
//   node tests/layout.cjs
//
// Checks every width that matters, with voices installed, because the empty
// state is not where it went wrong.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');

const WIDTHS = [320, 360, 414, 768, 1100];
const ok = [], bad = [];
const check = (n, pass, note) => {
  (pass ? ok : bad).push(n);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${n}${note ? '  — ' + note : ''}`);
};

const seed = async (p) => p.evaluate(async () => {
  const open = () => new Promise((res, rej) => {
    const r = indexedDB.open('lector');
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  let db = await open();
  for (let i = 0; i < 100 && !db.objectStoreNames.contains('voices'); i++) {
    db.close(); await new Promise((r) => setTimeout(r, 100)); db = await open();
  }
  if (!db.objectStoreNames.contains('voices')) throw new Error('no database');
  const tiny = new Blob([new Uint8Array(16)]);
  await new Promise((res, rej) => {
    const tx = db.transaction(['voices', 'settings'], 'readwrite');
    const v = tx.objectStore('voices');
    // The longest real names, so the worst case is what is measured.
    v.put({ id: 'en_GB-alba-medium', name: 'alba', language: 'English (GB)',
            quality: 'medium', bytes: 63201000, model: tiny, config: {}, addedAt: 1 });
    v.put({ id: 'en_US-hfc_female-medium', name: 'hfc_female', language: 'English (US)',
            quality: 'medium', bytes: 63201000, model: tiny, config: {}, addedAt: 2 });
    v.put({ id: 'kokoro:af_heart', name: 'Heart', language: 'English (US)', quality: '',
            bytes: 522240, engine: 'kokoro', addedAt: 3 });
    tx.objectStore('settings').put({ key: 'settings', voiceId: 'en_GB-alba-medium', rate: 1,
      theme: 'light', threads: 0, fontScale: 1, autoScroll: true, skipHeadings: false });
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
});

(async () => {
  const srv = spawn('node', [path.join(__dirname, 'static-host.cjs')], { stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 1200));
  const b = await chromium.launch({ args: ['--no-sandbox'] });

  for (const width of WIDTHS) {
    const ctx = await b.newContext({ viewport: { width, height: 1000 } });
    const p = await ctx.newPage();
    await p.goto('http://localhost:4190/', { waitUntil: 'load' });
    await p.waitForSelector('.brand', { timeout: 20000 });
    await seed(p);
    await p.reload({ waitUntil: 'load' });
    await p.waitForSelector('.brand', { timeout: 20000 });
    await p.click('text=Voices');
    await p.waitForSelector('.vcard', { timeout: 20000 });
    // Show every voice and open the Piper list: the widest rows are in there.
    for (const label of ['Show all', 'Show']) {
      const btn = p.locator(`button:text-is("${label}")`).first();
      if (await btn.count()) { await btn.click(); await p.waitForTimeout(250); }
    }
    await p.waitForTimeout(400);

    const r = await p.evaluate(() => {
      const lim = document.documentElement.clientWidth;
      const over = [];
      for (const e of document.querySelectorAll('.vcard, .vcard *')) {
        const b = e.getBoundingClientRect();
        if (b.right > lim + 0.5 || b.left < -0.5) {
          over.push((e.className || e.tagName) + ': ' + (e.textContent || '').trim().slice(0, 24));
        }
      }
      // The symptom that started this: the name column was squeezed to 7px of
      // a 334px row, so "hfc female · United States · medium" stacked one word
      // per line and the row grew to 256px tall.
      //
      // Counting line boxes needs a Range: getClientRects() on a block element
      // returns its one border box however many lines the text takes, which is
      // why an earlier version of this check passed the broken layout.
      const lineCount = (el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        return r.getClientRects().length;
      };
      const hit = [];
      const cramped = [];
      for (const card of document.querySelectorAll('.vcard')) {
        const n = card.querySelector('.vcard-name');
        if (!n) continue;
        const nb = n.getBoundingClientRect();
        for (const btn of card.querySelectorAll('button, .chip')) {
          const bb = btn.getBoundingClientRect();
          if (bb.left < nb.right - 0.5 && bb.right > nb.left + 0.5
           && bb.top < nb.bottom - 0.5 && bb.bottom > nb.top + 0.5) {
            hit.push((n.textContent || '').trim() + ' <- ' + (btn.textContent || 'chip').trim());
          }
        }
        const lines = lineCount(n);
        if (lines > 2) {
          cramped.push(`${(n.textContent || '').trim()} over ${lines} lines`);
        }
      }
      return { cards: document.querySelectorAll('.vcard').length, over, cramped, hit,
               scrollW: document.documentElement.scrollWidth, lim };
    });

    // Without this, renaming the markup makes every check above pass on an
    // empty set and the guard quietly stops guarding.
    check(`${width}px: the voice cards were actually found`, r.cards >= 8, `${r.cards} cards`);
    check(`${width}px: no voice card overflows its page`, r.over.length === 0,
          r.over.slice(0, 3).join(' | ') || `${r.cards} cards`);
    check(`${width}px: nothing sits on top of a voice name`, r.hit.length === 0,
          r.hit.slice(0, 3).join(' | ') || `${r.cards} cards clear`);
    check(`${width}px: no voice name squeezed into a column`, r.cramped.length === 0,
          r.cramped.slice(0, 3).join(' | ') || 'all names have room');
    check(`${width}px: page does not scroll sideways`, r.scrollW <= r.lim + 0.5,
          `${r.scrollW} vs ${r.lim}`);
    await ctx.close();
  }

  console.log(`\n==== ${ok.length} passed, ${bad.length} failed ====`);
  if (bad.length) console.log('failed:', bad.join(', '));
  await b.close(); srv.kill();
  process.exit(bad.length ? 1 : 0);
})().catch((e) => { console.error('CRASH', e); process.exit(2); });
