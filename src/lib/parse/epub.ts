import { unzipSync, strFromU8 } from 'fflate';
import type { Block } from './text';
import type { ParsedDoc } from './pdf';

const BLOCK_TAGS = new Set([
  'P', 'DIV', 'LI', 'DD', 'DT', 'BLOCKQUOTE', 'PRE', 'TD', 'TH', 'CAPTION', 'FIGCAPTION',
]);
const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const DROP_TAGS = new Set(['SCRIPT', 'STYLE', 'HEAD', 'NAV', 'SVG', 'IMG', 'AUDIO', 'VIDEO', 'TABLE']);

const resolvePath = (base: string, rel: string) => {
  if (/^[a-z]+:/i.test(rel)) return rel;
  const stack = base.split('/').slice(0, -1);
  for (const part of rel.replace(/^\.\//, '').split('/')) {
    if (part === '..') stack.pop();
    else if (part !== '.') stack.push(part);
  }
  return stack.join('/');
};

/** Pull readable blocks out of one XHTML document. */
function extractBlocks(xhtml: string): { blocks: Block[]; title: string } {
  const doc = new DOMParser().parseFromString(xhtml, 'application/xhtml+xml');
  const root =
    doc.querySelector('parsererror')
      ? new DOMParser().parseFromString(xhtml, 'text/html').body
      : doc.body ?? doc.documentElement;
  if (!root) return { blocks: [], title: '' };

  // footnotes, page-break artefacts and nav lists are not part of the prose
  root.querySelectorAll(
    '[epub\\:type~="note"],[epub\\:type~="footnote"],[epub\\:type~="rearnote"],' +
    '[epub\\:type~="pagebreak"],[role="doc-footnote"],[role="doc-noteref"],' +
    'sup,.footnote,.footnotes,.noteref,nav,script,style',
  ).forEach((el) => el.remove());

  const blocks: Block[] = [];
  let title = '';
  const push = (text: string, heading: boolean) => {
    const t = text.replace(/\s+/g, ' ').trim();
    if (!t) return;
    if (heading && !title) title = t;
    const last = blocks[blocks.length - 1];
    if (last && last.text === t) return; // duplicated title markup
    blocks.push({ text: t, heading });
  };

  const walk = (node: Element) => {
    for (const child of Array.from(node.children)) {
      const tag = child.tagName.toUpperCase();
      if (DROP_TAGS.has(tag)) continue;
      if (HEADING_TAGS.has(tag)) { push(child.textContent ?? '', true); continue; }
      const hasBlockChild = Array.from(child.children).some(
        (c) => BLOCK_TAGS.has(c.tagName.toUpperCase()) || HEADING_TAGS.has(c.tagName.toUpperCase()),
      );
      if (BLOCK_TAGS.has(tag) && !hasBlockChild) { push(child.textContent ?? '', false); continue; }
      walk(child);
    }
  };
  walk(root as Element);

  // some books wrap everything in spans with no block elements at all
  if (!blocks.length) {
    const txt = (root.textContent ?? '').trim();
    if (txt) for (const p of txt.split(/\n\s*\n/)) push(p, false);
  }
  return { blocks, title };
}

export async function parseEpub(
  file: File,
  onProgress?: (frac: number, note: string) => void,
): Promise<ParsedDoc & { cover?: Blob }> {
  const zip = unzipSync(new Uint8Array(await file.arrayBuffer()));
  const read = (p: string) => (zip[p] ? strFromU8(zip[p]) : null);

  const container = read('META-INF/container.xml');
  if (!container) throw new Error('Not a valid EPUB: META-INF/container.xml missing');
  const opfPath =
    new DOMParser().parseFromString(container, 'application/xml')
      .querySelector('rootfile')?.getAttribute('full-path') ?? '';
  const opfText = read(opfPath);
  if (!opfText) throw new Error('Not a valid EPUB: package document missing');
  const opf = new DOMParser().parseFromString(opfText, 'application/xml');

  const metaText = (sel: string) => opf.querySelector(sel)?.textContent?.trim() ?? '';
  const title = metaText('metadata > *|title, metadata > title');
  const author = metaText('metadata > *|creator, metadata > creator');

  // manifest: id -> {href, mediaType, properties}
  const manifest = new Map<string, { href: string; type: string; props: string }>();
  opf.querySelectorAll('manifest > item').forEach((it) => {
    manifest.set(it.getAttribute('id') ?? '', {
      href: resolvePath(opfPath, it.getAttribute('href') ?? ''),
      type: it.getAttribute('media-type') ?? '',
      props: it.getAttribute('properties') ?? '',
    });
  });

  // cover image, if the book declares one
  let cover: Blob | undefined;
  const coverItem =
    [...manifest.values()].find((m) => m.props.includes('cover-image')) ??
    manifest.get(opf.querySelector('metadata > meta[name="cover"]')?.getAttribute('content') ?? '');
  if (coverItem && zip[coverItem.href]) {
    cover = new Blob([zip[coverItem.href] as BlobPart], { type: coverItem.type || 'image/jpeg' });
  }

  // reading order
  const spine = [...opf.querySelectorAll('spine > itemref')]
    .filter((ir) => ir.getAttribute('linear') !== 'no')
    .map((ir) => manifest.get(ir.getAttribute('idref') ?? ''))
    .filter((m): m is { href: string; type: string; props: string } =>
      !!m && /xhtml|html|xml/.test(m.type));

  // titles from the navigation document / NCX, keyed by file
  const navTitles = new Map<string, string>();
  const navItem = [...manifest.values()].find((m) => m.props.includes('nav'));
  const navText = navItem ? read(navItem.href) : null;
  if (navText && navItem) {
    const nav = new DOMParser().parseFromString(navText, 'application/xhtml+xml');
    nav.querySelectorAll('nav a[href], a[href]').forEach((a) => {
      const href = resolvePath(navItem.href, (a.getAttribute('href') ?? '').split('#')[0]);
      const t = a.textContent?.replace(/\s+/g, ' ').trim();
      if (href && t && !navTitles.has(href)) navTitles.set(href, t);
    });
  } else {
    const ncx = [...manifest.values()].find((m) => m.type.includes('dtbncx'));
    const ncxText = ncx ? read(ncx.href) : null;
    if (ncxText && ncx) {
      const d = new DOMParser().parseFromString(ncxText, 'application/xml');
      d.querySelectorAll('navPoint').forEach((np) => {
        const href = resolvePath(ncx.href, (np.querySelector('content')?.getAttribute('src') ?? '').split('#')[0]);
        const t = np.querySelector('navLabel > text')?.textContent?.replace(/\s+/g, ' ').trim();
        if (href && t && !navTitles.has(href)) navTitles.set(href, t);
      });
    }
  }

  const blocks: Block[] = [];
  const marks: Array<{ block: number; title: string }> = [];
  for (let i = 0; i < spine.length; i++) {
    const xhtml = read(spine[i].href);
    if (!xhtml) continue;
    const got = extractBlocks(xhtml);
    if (!got.blocks.length) continue;
    const chapTitle = navTitles.get(spine[i].href) || got.title || `Section ${marks.length + 1}`;
    marks.push({ block: blocks.length, title: chapTitle });
    blocks.push(...got.blocks);
    onProgress?.((i + 1) / spine.length, `section ${i + 1} of ${spine.length}`);
  }
  if (!blocks.length) throw new Error('No readable text found in this EPUB');

  return { title, author, blocks, marks, cover };
}

export async function parseTxt(file: File): Promise<ParsedDoc> {
  const text = await file.text();
  const blocks: Block[] = [];
  const marks: Array<{ block: number; title: string }> = [];
  for (const para of text.split(/\n\s*\n/)) {
    const t = para.replace(/\s+/g, ' ').trim();
    if (!t) continue;
    const heading = t.length < 80 &&
      /^(chapter|part|book|section|\d+\.)\s*/i.test(t) && !/[.!?]$/.test(t);
    if (heading) marks.push({ block: blocks.length, title: t });
    blocks.push({ text: t, heading });
  }
  return { title: '', author: '', blocks, marks };
}
