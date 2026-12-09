/**
 * Text normalisation and sentence segmentation.
 *
 * Everything here is tuned for *listening* rather than reading: artefacts that
 * the eye skips over (hyphenation, running heads, footnote markers, page
 * numbers) are intolerable when read aloud, so they are removed aggressively.
 */

/** Abbreviations that end in '.' but do not end a sentence. */
const ABBREV = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'rev', 'hon', 'st', 'sr', 'jr', 'esq',
  'inc', 'ltd', 'co', 'corp', 'dept', 'univ', 'est', 'approx', 'appt',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec',
  'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat', 'sun',
  'vs', 'etc', 'al', 'cf', 'ca', 'vol', 'no', 'nos', 'pp', 'ed', 'eds', 'fig', 'figs',
  'ch', 'chap', 'sec', 'par', 'ibid', 'viz', 'resp', 'min', 'max', 'approx',
  'lb', 'lbs', 'oz', 'ft', 'in', 'cm', 'mm', 'km', 'kg', 'hr', 'hrs', 'sq',
  'gen', 'col', 'capt', 'lt', 'sgt', 'maj', 'adm', 'gov', 'sen', 'rep', 'pres',
]);

const LIGATURES: Array<[RegExp, string]> = [
  [/ﬀ/g, 'ff'], [/ﬁ/g, 'fi'], [/ﬂ/g, 'fl'],
  [/ﬃ/g, 'ffi'], [/ﬄ/g, 'ffl'], [/ﬅ/g, 'st'], [/ﬆ/g, 'st'],
  [/œ/g, 'oe'], [/Œ/g, 'OE'], [/æ/g, 'ae'], [/Æ/g, 'AE'],
];

/** Collapse typographic noise into plain, speakable characters. */
export function normalise(raw: string): string {
  let t = raw.normalize('NFKC');
  for (const [re, to] of LIGATURES) t = t.replace(re, to);
  t = t
    // De-hyphenate words broken across a line. This must happen before dashes
    // are rewritten. Both shapes occur in the wild: a real newline, or a space
    // where the extractor flattened the break. Requiring the hyphen to touch
    // the preceding letter protects genuine dashes (" - ") and compounds
    // ("well-known"). The text is spoken, so losing the hyphen is harmless.
    .replace(/(\p{Ll})-\s*\n\s*(\p{Ll})/gu, '$1$2')
    .replace(/(\p{Ll})-[ \t]+(\p{Ll})/gu, '$1$2')
    // quotes and dashes
    .replace(/[‘’‚‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[–—―]/g, ' - ')
    .replace(/…/g, '...')
    // zero-width, soft hyphen, BOM, non-breaking space
    .replace(/[​-‍⁠﻿­]/g, '')
    .replace(/[   ]/g, ' ')
    // bullets and list glyphs become sentence-ish pauses
    .replace(/[•‣◦⁃∙▪●·]/g, '. ')
    // a line break inside a sentence is just a space
    .replace(/([^\n.!?:;"'\)\]])\n(?=[\p{Ll}\(])/gu, '$1 ')
    // footnote / citation markers:  word[12]  word¹²  (Smith, 2004)-style refs kept
    .replace(/\[\s*\d+(\s*[,–-]\s*\d+)*\s*\]/g, '')
    .replace(/[¹²³⁰-⁹]+/g, '')
    // URLs and emails are unlistenable
    .replace(/\bhttps?:\/\/\S+/gi, '')
    .replace(/\bwww\.\S+/gi, '')
    .replace(/\b[\w.+-]+@[\w-]+\.[\w.]+\b/g, '')
    // runs of dots/underscores from tables of contents
    .replace(/[.·]{3,}\s*\d*/g, ' ')
    .replace(/_{2,}/g, ' ')
    // tidy whitespace, keep paragraph breaks
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n');
  return t.trim();
}

/** Lines that are almost certainly running heads, folios or page furniture. */
export function isJunkLine(line: string): boolean {
  const t = line.trim();
  if (!t) return true;
  if (/^\d{1,4}$/.test(t)) return true;                     // bare page number
  if (/^(page\s+)?\d{1,4}\s*(\/|of)\s*\d{1,4}$/i.test(t)) return true;
  if (/^[ivxlcdm]{1,7}$/i.test(t) && t.length <= 5) return true; // roman folio
  if (/^[-–—*·•\s.]+$/.test(t)) return true;                 // rules and dinkuses
  const letters = t.replace(/[^\p{L}]/gu, '').length;
  if (letters === 0) return true;
  return false;
}

export function countWords(s: string): number {
  return (s.match(/[\p{L}\d'’-]+/gu) ?? []).length;
}

const MAX_CHARS = 320; // keep latency low and highlighting granular
const MIN_CHARS = 12;  // avoid one-word fragments

/** True when `.` at `i` is a genuine sentence end. */
function endsSentence(text: string, i: number): boolean {
  const ch = text[i];
  if (ch === '!' || ch === '?') return true;
  if (ch !== '.') return false;
  // decimal numbers: 4.50
  if (/\d/.test(text[i - 1] ?? '') && /\d/.test(text[i + 1] ?? '')) return false;
  // single initial: "J. R. R. Tolkien"
  const before = text.slice(Math.max(0, i - 2), i);
  if (/(^|\s)\p{Lu}$/u.test(before)) return false;
  // known abbreviation
  const m = /([\p{L}]+)$/u.exec(text.slice(Math.max(0, i - 12), i));
  if (m && ABBREV.has(m[1].toLowerCase())) return false;
  // dotted acronym: U.S.A.
  if (/\p{Lu}\.\p{Lu}$/u.test(text.slice(Math.max(0, i - 3), i))) return false;
  return true;
}

/** Split one paragraph into speakable sentences. */
export function splitSentences(para: string): string[] {
  const text = para.trim();
  if (!text) return [];
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (!/[.!?]/.test(text[i])) continue;
    if (!endsSentence(text, i)) continue;
    // swallow trailing quotes/brackets and repeated punctuation
    let j = i + 1;
    while (j < text.length && /["'\)\]”’.!?]/.test(text[j])) j++;
    if (j < text.length && !/\s/.test(text[j])) continue; // mid-token, e.g. "no.5"
    out.push(text.slice(start, j).trim());
    start = j;
  }
  if (start < text.length) out.push(text.slice(start).trim());

  // break over-long sentences on weaker punctuation, then on word boundaries
  const sized: string[] = [];
  for (const s of out.filter(Boolean)) {
    if (s.length <= MAX_CHARS) { sized.push(s); continue; }
    let buf = '';
    for (const part of s.split(/(?<=[;:,—])\s+/)) {
      if ((buf + ' ' + part).trim().length > MAX_CHARS && buf) { sized.push(buf.trim()); buf = part; }
      else buf = (buf ? buf + ' ' : '') + part;
    }
    if (buf.trim()) sized.push(buf.trim());
  }
  const hard: string[] = [];
  for (const s of sized) {
    if (s.length <= MAX_CHARS * 1.6) { hard.push(s); continue; }
    const words = s.split(' ');
    let buf = '';
    for (const w of words) {
      if ((buf + ' ' + w).length > MAX_CHARS && buf) { hard.push(buf); buf = w; }
      else buf = buf ? buf + ' ' + w : w;
    }
    if (buf) hard.push(buf);
  }

  // Glue away fragments too short to synthesise cleanly on their own. Short
  // but *complete* sentences ("Two returned.") are left alone, so highlighting
  // and seeking stay sentence-accurate.
  const tooSmall = (x: string) => x.length < MIN_CHARS || countWords(x) < 2;
  const merged: string[] = [];
  for (const s of hard) {
    const prev = merged[merged.length - 1];
    if (prev && (tooSmall(s) || tooSmall(prev)) &&
        prev.length + s.length + 1 <= MAX_CHARS) {
      merged[merged.length - 1] = prev + ' ' + s;
    } else merged.push(s);
  }
  return merged.filter((s) => /\p{L}|\d/u.test(s));
}

export interface Block { text: string; heading: boolean; }

/** Paragraph/heading blocks -> flat sentence list with chapter boundaries. */
export function blocksToSentences(blocks: Block[], opts: { skipHeadings?: boolean } = {}) {
  const sentences: Array<{ text: string; para: boolean; heading: boolean }> = [];
  for (const b of blocks) {
    const clean = b.text.replace(/\s+/g, ' ').trim();
    if (!clean || isJunkLine(clean)) continue;
    if (b.heading) {
      if (opts.skipHeadings) continue;
      // a heading is read as its own unit, with a full stop so the voice lands
      const h = /[.!?:]$/.test(clean) ? clean : clean + '.';
      sentences.push({ text: h, para: true, heading: true });
      continue;
    }
    const parts = splitSentences(clean);
    parts.forEach((p, i) => sentences.push({ text: p, para: i === 0, heading: false }));
  }
  return sentences;
}

