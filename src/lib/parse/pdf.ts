import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { normalise, isJunkLine, type Block } from './text';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

interface Line { y: number; x: number; h: number; text: string; endX: number; }

export interface ParsedDoc {
  title: string;
  author: string;
  blocks: Block[];
  /** block index -> chapter title, from the PDF outline or heading detection */
  marks: Array<{ block: number; title: string }>;
}

/**
 * Delete running heads and feet.
 *
 * Candidates are chosen by their position on the page rather than by their
 * order in the content stream, because many producers emit page furniture
 * last. A candidate is dropped only when the same text (digits masked, so
 * "Page 7" and "Page 8" count as one) appears in the margin of enough pages
 * to be furniture rather than prose.
 */
function stripRepeatedEdges(pages: Line[][], heights: number[]) {
  if (pages.length < 2) return;
  const MARGIN = 0.085; // fraction of page height treated as header/footer band
  const key = (t: string) => t.trim().replace(/\d+/g, '#').toLowerCase();
  const inMargin = (l: Line, h: number) => h > 0 && (l.y > h * (1 - MARGIN) || l.y < h * MARGIN);

  const tally = new Map<string, number>();
  pages.forEach((lines, i) => {
    const seen = new Set<string>();
    for (const l of lines) {
      if (!inMargin(l, heights[i])) continue;
      const k = key(l.text);
      if (k.length > 1 && k.length < 90) seen.add(k);
    }
    for (const k of seen) tally.set(k, (tally.get(k) ?? 0) + 1);
  });

  const threshold = Math.max(2, Math.floor(pages.length * 0.4));
  const furniture = new Set([...tally].filter(([, n]) => n >= threshold).map(([k]) => k));
  if (!furniture.size) return;
  pages.forEach((lines, i) => {
    pages[i] = lines.filter((l) => !(inMargin(l, heights[i]) && furniture.has(key(l.text))));
  });
}

/**
 * Extract reading-order text from a PDF.
 *
 * pdf.js hands back positioned glyph runs, not paragraphs, so lines are
 * rebuilt from Y positions and then merged into paragraphs by vertical gap.
 */
export async function parsePdf(
  file: File,
  onProgress?: (frac: number, note: string) => void,
): Promise<ParsedDoc> {
  const data = new Uint8Array(await file.arrayBuffer());
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, useSystemFonts: false }).promise;

  const meta = await doc.getMetadata().catch(() => null);
  const info = (meta?.info ?? {}) as Record<string, string>;

  // page index -> first line index, so outline destinations can be mapped
  const pageLines: Line[][] = [];
  const pageHeights: number[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    pageHeights.push(page.getViewport({ scale: 1 }).height);
    const content = await page.getTextContent();
    const items = content.items as Array<{
      str: string; transform: number[]; height: number; width: number; hasEOL?: boolean;
    }>;
    const lines: Line[] = [];
    for (const it of items) {
      if (!it.str) continue;
      const y = Math.round(it.transform[5] * 10) / 10;
      const x = it.transform[4];
      const h = it.height || Math.abs(it.transform[3]) || 10;
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - y) <= Math.max(1.5, h * 0.4)) {
        // Same visual line. pdf.js splits a line into runs wherever the font or
        // glyph spacing changes, so decide on a space from the real horizontal
        // gap: letter-spaced headings would otherwise come out as "T HE LON G".
        const gap = x - last.endX;
        const needSpace =
          !/\s$/.test(last.text) && !/^\s/.test(it.str) && gap > h * 0.22;
        last.text += (needSpace ? ' ' : '') + it.str;
        last.h = Math.max(last.h, h);
        last.endX = Math.max(last.endX, x + (it.width || 0));
      } else {
        lines.push({ y, x, h, text: it.str, endX: x + (it.width || 0) });
      }
    }
    pageLines.push(lines.filter((l) => l.text.trim()));
    page.cleanup();
    if (onProgress && p % 5 === 0) onProgress(p / doc.numPages * 0.8, `page ${p} of ${doc.numPages}`);
  }

  stripRepeatedEdges(pageLines, pageHeights);

  // body text size = most common rounded line height
  const freq = new Map<number, number>();
  for (const ls of pageLines) for (const l of ls) {
    const k = Math.round(l.h);
    freq.set(k, (freq.get(k) ?? 0) + l.text.length);
  }
  const bodyH = [...freq.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 10;

  // merge lines into paragraph blocks
  const blocks: Block[] = [];
  const pageFirstBlock: number[] = [];
  for (let p = 0; p < pageLines.length; p++) {
    pageFirstBlock[p] = blocks.length;
    const lines = pageLines[p];
    let buf = '';
    let bufHeading = false;
    const flush = () => {
      const t = buf.trim();
      if (t && !isJunkLine(t)) blocks.push({ text: t, heading: bufHeading });
      buf = '';
      bufHeading = false;
    };
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      const prev = lines[i - 1];
      const isHeading =
        l.h >= bodyH * 1.18 && l.text.trim().length < 120 && !/[.;,]$/.test(l.text.trim());
      const gap = prev ? prev.y - l.y : 0;
      const bigGap = prev ? gap > l.h * 1.9 : false;
      const endsPara = prev ? /[.!?"'”]$/.test(prev.text.trim()) : false;
      const indented = prev ? l.x > prev.x + l.h * 0.8 : false;
      const newBlock =
        !prev || isHeading !== bufHeading || bigGap || (endsPara && indented) ||
        (endsPara && bigGap);
      if (newBlock && buf) flush();
      bufHeading = isHeading;
      buf = buf ? buf + '\n' + l.text : l.text;
    }
    flush();
    if (onProgress && p % 20 === 0) onProgress(0.8 + (p / pageLines.length) * 0.15, 'building text');
  }

  // chapters: prefer the PDF's own outline
  const marks: Array<{ block: number; title: string }> = [];
  try {
    const outline = await doc.getOutline();
    if (outline?.length) {
      for (const item of outline) {
        const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest;
        const ref = Array.isArray(dest) ? dest[0] : null;
        if (!ref) continue;
        const pageIdx = await doc.getPageIndex(ref as never).catch(() => -1);
        if (pageIdx < 0) continue;
        const title = String(item.title ?? '').trim();
        if (title) marks.push({ block: pageFirstBlock[pageIdx] ?? 0, title });
      }
    }
  } catch { /* outline is optional */ }

  if (!marks.length) {
    blocks.forEach((b, i) => {
      const t = b.text.trim();
      if (b.heading && t.length < 90) marks.push({ block: i, title: t });
      else if (/^(chapter|part|book|section)\s+([0-9]+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten)\b/i.test(t) && t.length < 90)
        marks.push({ block: i, title: t });
    });
  }

  onProgress?.(1, 'done');
  return {
    // an empty title lets the importer fall back to a tidied file name
    title: (info.Title || '').trim(),
    author: (info.Author || '').trim(),
    blocks,
    marks: dedupeMarks(marks),
  };
}

export function dedupeMarks(marks: Array<{ block: number; title: string }>) {
  const seen = new Set<number>();
  return marks
    .sort((a, b) => a.block - b.block)
    .filter((m) => (seen.has(m.block) ? false : (seen.add(m.block), true)));
}

export { normalise };
