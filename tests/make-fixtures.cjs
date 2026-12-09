const { chromium } = require('playwright');
const chapters = [
  ['Chapter One: The Lighthouse', [
    'The lamp had been burning for ninety years before anyone thought to ask who lit it. Dr. Aldous Finch arrived on the 14th of March, 1927, carrying nothing but a leather case and an unreasonable confidence.',
    'He paid $4.50 for the ferry crossing — a sum he would later describe, in his famous monograph, as the best investment of his career. The keeper met him at the jetty and said nothing at all.',
    'Was it stubbornness? Perhaps. The islanders had their own explanation, and it involved neither science nor Dr. Finch.',
  ]],
  ['Chapter Two: What the Tide Left', [
    'By 1931 the correspondence ran to some 400 letters. Each one was numbered, catalogued, and ignored by the Royal Society.',
    'There is a particular kind of silence that follows a discovery nobody wants; Finch learned to work inside it. He wrote of "the long patience of unfash-\nionable ideas" and then, characteristically, underlined it twice.',
    'The tide took the jetty in the winter of 1934. It did not take the lamp.',
  ]],
  ['Chapter Three: The Argument', [
    'Prof. Enid Mowbray published her rebuttal in April. It was nine pages long and devastatingly polite.',
    'Finch replied in a single paragraph. Historians still disagree about whether this was confidence or exhaustion; Mowbray herself thought it was neither, and said so, at length, for thirty years.',
    'The lamp, meanwhile, kept turning. Nobody had asked it to.',
  ]],
];
const body = chapters.map(([t, ps]) => `<h1>${t}</h1>` + ps.map(p => `<p>${p}</p>`).join('')).join('<div style="page-break-before:always"></div>');
const html = `<!doctype html><meta charset="utf-8"><style>
 @page { size: A5; margin: 18mm 16mm; }
 body { font-family: Georgia, serif; font-size: 11pt; line-height: 1.5; }
 h1 { font-size: 15pt; margin: 0 0 12pt; }
 p { margin: 0 0 9pt; text-align: justify; text-indent: 1.2em; }
 p:first-of-type { text-indent: 0; }
</style><body>${body}</body>`;
(async () => {
  const b = await chromium.launch({ args: ['--no-sandbox'] });
  const p = await b.newPage();
  await p.setContent(html);
  await p.pdf({ path: 'fixtures/the-lighthouse.pdf', format: 'A5',
    displayHeaderFooter: true,
    headerTemplate: '<div style="font-size:7pt;width:100%;text-align:center;color:#555">THE LONG PATIENCE &mdash; A. FINCH</div>',
    footerTemplate: '<div style="font-size:7pt;width:100%;text-align:center;color:#555"><span class="pageNumber"></span></div>',
    margin: { top: '18mm', bottom: '16mm', left: '16mm', right: '16mm' } });
  await b.close();
})();
