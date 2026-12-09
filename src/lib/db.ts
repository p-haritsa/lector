import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export type SourceKind = 'pdf' | 'epub' | 'txt';

export interface Chapter {
  title: string;
  /** index of first sentence belonging to this chapter */
  start: number;
  /** index after the last sentence of this chapter */
  end: number;
}

export interface Book {
  id: string;
  title: string;
  author: string;
  source: SourceKind;
  addedAt: number;
  sentenceCount: number;
  wordCount: number;
  chapters: Chapter[];
  /** last listening position */
  progress: { sentence: number; offset: number };
  /** voice this book's cached audio was rendered with */
  renderedVoice?: string;
  cover?: Blob;
}

/** One spoken unit. Audio is cached per (book, voice, index). */
export interface Sentence {
  key: string; // `${bookId}:${index}` – zero padded for ordering
  bookId: string;
  index: number;
  chapter: number;
  text: string;
  /** soft break before this sentence (paragraph boundary) */
  para: boolean;
}

export interface AudioChunk {
  key: string; // `${bookId}:${voiceId}:${index}`
  bookId: string;
  voiceId: string;
  index: number;
  /** 16-bit mono PCM wav */
  wav: Blob;
  duration: number;
  bytes: number;
}

export interface StoredVoice {
  id: string;
  name: string;
  language: string;
  quality: string;
  bytes: number;
  model: ArrayBuffer;
  config: unknown;
  addedAt: number;
}

export interface Settings {
  key: 'settings';
  voiceId?: string;
  rate: number;
  theme: 'dark' | 'light' | 'sepia';
  threads: number;
  fontScale: number;
  autoScroll: boolean;
  skipHeadings: boolean;
}

interface LectorDB extends DBSchema {
  books: { key: string; value: Book };
  sentences: { key: string; value: Sentence; indexes: { byBook: string } };
  audio: { key: string; value: AudioChunk; indexes: { byBookVoice: [string, string] } };
  voices: { key: string; value: StoredVoice };
  settings: { key: string; value: Settings };
}

export const DEFAULT_SETTINGS: Settings = {
  key: 'settings',
  rate: 1,
  theme: 'dark',
  threads: 0, // 0 = auto
  fontScale: 1,
  autoScroll: true,
  skipHeadings: false,
};

let dbp: Promise<IDBPDatabase<LectorDB>> | null = null;

export function db() {
  if (!dbp) {
    dbp = openDB<LectorDB>('lector', 1, {
      upgrade(d) {
        d.createObjectStore('books', { keyPath: 'id' });
        const s = d.createObjectStore('sentences', { keyPath: 'key' });
        s.createIndex('byBook', 'bookId');
        const a = d.createObjectStore('audio', { keyPath: 'key' });
        a.createIndex('byBookVoice', ['bookId', 'voiceId']);
        d.createObjectStore('voices', { keyPath: 'id' });
        d.createObjectStore('settings', { keyPath: 'key' });
      },
    });
  }
  return dbp;
}

export const sKey = (bookId: string, i: number) => `${bookId}:${String(i).padStart(7, '0')}`;
export const aKey = (bookId: string, voiceId: string, i: number) =>
  `${bookId}:${voiceId}:${String(i).padStart(7, '0')}`;

export async function getSettings(): Promise<Settings> {
  const d = await db();
  return (await d.get('settings', 'settings')) ?? DEFAULT_SETTINGS;
}

export async function saveSettings(patch: Partial<Settings>): Promise<Settings> {
  const d = await db();
  const next = { ...(await getSettings()), ...patch, key: 'settings' as const };
  await d.put('settings', next);
  return next;
}

export async function listBooks(): Promise<Book[]> {
  const d = await db();
  const all = await d.getAll('books');
  return all.sort((a, b) => b.addedAt - a.addedAt);
}

export async function getSentences(bookId: string, from = 0, to = Infinity): Promise<Sentence[]> {
  const d = await db();
  const all = await d.getAllFromIndex('sentences', 'byBook', bookId);
  all.sort((a, b) => a.index - b.index);
  return to === Infinity && from === 0 ? all : all.slice(from, to);
}

export async function putBook(book: Book, sentences: Sentence[]) {
  const d = await db();
  const tx = d.transaction(['books', 'sentences'], 'readwrite');
  await tx.objectStore('books').put(book);
  const store = tx.objectStore('sentences');
  for (const s of sentences) store.put(s);
  await tx.done;
}

export async function deleteBook(bookId: string) {
  const d = await db();
  const sents = await d.getAllKeysFromIndex('sentences', 'byBook', bookId);
  const tx = d.transaction(['books', 'sentences'], 'readwrite');
  tx.objectStore('books').delete(bookId);
  for (const k of sents) tx.objectStore('sentences').delete(k);
  await tx.done;
  await clearAudio(bookId);
}

export async function clearAudio(bookId: string, voiceId?: string) {
  const d = await db();
  let tx = d.transaction('audio', 'readwrite');
  let cursor = await tx.store.openCursor();
  const doomed: string[] = [];
  while (cursor) {
    const v = cursor.value;
    if (v.bookId === bookId && (!voiceId || v.voiceId === voiceId)) doomed.push(v.key);
    cursor = await cursor.continue();
  }
  await tx.done;
  tx = d.transaction('audio', 'readwrite');
  for (const k of doomed) tx.store.delete(k);
  await tx.done;
}

export async function audioStats(bookId: string, voiceId: string) {
  const d = await db();
  const rows = await d.getAllFromIndex('audio', 'byBookVoice', [bookId, voiceId]);
  return {
    count: rows.length,
    bytes: rows.reduce((a, r) => a + r.bytes, 0),
    duration: rows.reduce((a, r) => a + r.duration, 0),
    have: new Set(rows.map((r) => r.index)),
  };
}

export async function storageUsage() {
  if (!navigator.storage?.estimate) return null;
  const e = await navigator.storage.estimate();
  return { used: e.usage ?? 0, quota: e.quota ?? 0 };
}
