import { parsePdf, dedupeMarks } from './parse/pdf';
import { parseEpub, parseTxt } from './parse/epub';
import { normalise, splitSentences, isJunkLine, countWords, type Block } from './parse/text';
import { putBook, sKey, type Book, type Chapter, type Sentence, type SourceKind } from './db';

export interface ImportProgress { frac: number; note: string; }

const MIN_CHAPTER_SENTENCES = 4;

/** "the-lighthouse" -> "The Lighthouse"; real metadata titles are left alone. */
function titleFromName(name: string): string {
  const base = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
  const small = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'in', 'on', 'to', 'for', 'at', 'by', 'from', 'with']);
  return base
    .split(' ')
    .map((w, i) => (i > 0 && small.has(w.toLowerCase())
      ? w.toLowerCase()
      : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

export function detectKind(file: File): SourceKind {
  const n = file.name.toLowerCase();
  if (n.endsWith('.epub')) return 'epub';
  if (n.endsWith('.pdf')) return 'pdf';
  if (n.endsWith('.txt') || n.endsWith('.md') || n.endsWith('.text')) return 'txt';
  if (file.type === 'application/pdf') return 'pdf';
  if (file.type === 'application/epub+zip') return 'epub';
  return 'txt';
}

/**
 * Parse a file into sentences and chapters and store it.
 * Returns the stored book.
 */
export async function importFile(
  file: File,
  onProgress?: (p: ImportProgress) => void,
  opts: { skipHeadings?: boolean } = {},
): Promise<Book> {
  const kind = detectKind(file);
  const report = (frac: number, note: string) => onProgress?.({ frac, note });
  report(0.02, 'reading file');

  const parsed =
    kind === 'pdf' ? await parsePdf(file, (f, n) => report(0.02 + f * 0.6, n))
    : kind === 'epub' ? await parseEpub(file, (f, n) => report(0.02 + f * 0.6, n))
    : await parseTxt(file);

  report(0.66, 'cleaning text');

  // normalise every block, dropping furniture; keep an index map so chapter
  // marks recorded against raw block indices still line up
  const blocks: Block[] = [];
  const blockMap = new Map<number, number>(); // raw index -> kept index
  parsed.blocks.forEach((b, raw) => {
    const text = normalise(b.text).replace(/\s+/g, ' ').trim();
    if (!text || isJunkLine(text)) return;
    blockMap.set(raw, blocks.length);
    blocks.push({ text, heading: b.heading });
  });
  if (!blocks.length) throw new Error('No readable text found in this file.');

  report(0.74, 'splitting sentences');

  // flatten to sentences, remembering where each block starts
  const sentences: Sentence[] = [];
  const blockStart: number[] = [];
  let words = 0;
  blocks.forEach((b, bi) => {
    blockStart[bi] = sentences.length;
    const parts = b.heading
      ? (opts.skipHeadings ? [] : [/[.!?:]$/.test(b.text) ? b.text : b.text + '.'])
      : splitSentences(b.text);
    parts.forEach((text, i) => {
      words += countWords(text);
      sentences.push({
        key: '', bookId: '', index: sentences.length, chapter: 0,
        text, para: i === 0,
      });
    });
  });
  if (!sentences.length) throw new Error('No speakable sentences found in this file.');

  // chapters from the marks the parser found
  const marks = dedupeMarks(
    parsed.marks
      .map((m) => ({ block: blockMap.get(m.block) ?? blockMap.get(m.block + 1) ?? -1, title: m.title }))
      .filter((m) => m.block >= 0),
  );

  let chapters: Chapter[] = [];
  if (marks.length) {
    const bounds = marks.map((m) => ({ title: m.title, start: blockStart[m.block] ?? 0 }));
    if (bounds[0].start > 0) bounds.unshift({ title: 'Front matter', start: 0 });
    bounds.forEach((b, i) => {
      const end = i + 1 < bounds.length ? bounds[i + 1].start : sentences.length;
      if (end - b.start >= MIN_CHAPTER_SENTENCES || i === 0) {
        chapters.push({ title: b.title, start: b.start, end });
      } else if (chapters.length) {
        chapters[chapters.length - 1].end = end; // fold tiny section into previous
      }
    });
    chapters = chapters.filter((c) => c.end > c.start);
  }
  if (!chapters.length) {
    // no structure at all: cut into even parts so there is something to navigate
    const perPart = Math.max(40, Math.ceil(sentences.length / 20));
    for (let s = 0; s < sentences.length; s += perPart) {
      chapters.push({
        title: `Part ${chapters.length + 1}`,
        start: s,
        end: Math.min(sentences.length, s + perPart),
      });
    }
  }

  const id = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
  for (const c of chapters.keys()) {
    for (let i = chapters[c].start; i < chapters[c].end; i++) sentences[i].chapter = c;
  }
  for (const s of sentences) { s.bookId = id; s.key = sKey(id, s.index); }

  const book: Book = {
    id,
    title: (parsed.title?.trim() || titleFromName(file.name)).replace(/\s+/g, ' ').slice(0, 200),
    author: (parsed.author || '').trim().slice(0, 120),
    source: kind,
    addedAt: Date.now(),
    sentenceCount: sentences.length,
    wordCount: words,
    chapters,
    progress: { sentence: 0, offset: 0 },
    cover: 'cover' in parsed ? (parsed as { cover?: Blob }).cover : undefined,
  };

  report(0.9, 'saving');
  await putBook(book, sentences);
  report(1, 'done');
  return book;
}

/** Rough listening time: Piper's default pacing is close to 150 wpm. */
export const estimateMinutes = (words: number, rate = 1) => Math.round(words / (150 * rate));
