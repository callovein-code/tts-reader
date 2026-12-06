import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

export interface ArticleSource {
  url: string;
  /** How the text was obtained: a direct fetch or the fallback reader endpoint. */
  via: 'direct' | 'fallback';
  /** The fallback endpoint's host, when via === 'fallback'. */
  service?: string;
}

export interface Article {
  id: string;
  title: string;
  /** Text exactly as pasted / imported. */
  text: string;
  /** The text actually read (cleaned or not). Positions index into its segments. */
  body: string;
  cleaned: boolean;
  source?: ArticleSource;
  createdAt: number;
  updatedAt: number;
  lastReadAt: number | null;
  /** Last-read segment index. */
  position: number;
  segmentCount: number;
  /** 0..1 */
  progress: number;
  finished: boolean;
  wordCount: number;
}

interface LibrarySchema extends DBSchema {
  articles: {
    key: string;
    value: Article;
  };
}

/** IndexedDB-backed article store, with an in-memory fallback if IndexedDB is unavailable. */
export class Library {
  private dbPromise: Promise<IDBPDatabase<LibrarySchema> | null>;
  private memory = new Map<string, Article>();
  persistent = true;

  constructor(name = 'tts-reader') {
    this.dbPromise = (async () => {
      try {
        if (typeof indexedDB === 'undefined') throw new Error('no indexedDB');
        return await openDB<LibrarySchema>(name, 1, {
          upgrade(db) {
            if (!db.objectStoreNames.contains('articles')) db.createObjectStore('articles', { keyPath: 'id' });
          },
        });
      } catch (err) {
        console.warn('IndexedDB unavailable; the library will not persist.', err);
        this.persistent = false;
        return null;
      }
    })();
  }

  async list(): Promise<Article[]> {
    const db = await this.dbPromise;
    const all = db ? await db.getAll('articles') : [...this.memory.values()];
    return all.sort((a, b) => (b.lastReadAt ?? b.createdAt) - (a.lastReadAt ?? a.createdAt));
  }

  async get(id: string): Promise<Article | undefined> {
    const db = await this.dbPromise;
    return db ? db.get('articles', id) : this.memory.get(id);
  }

  async put(article: Article): Promise<void> {
    const db = await this.dbPromise;
    // Store a plain copy so later in-memory mutation doesn't race with the write.
    const copy = { ...article, source: article.source ? { ...article.source } : undefined };
    if (db) await db.put('articles', copy);
    else this.memory.set(article.id, copy);
  }

  async delete(id: string): Promise<void> {
    const db = await this.dbPromise;
    if (db) await db.delete('articles', id);
    else this.memory.delete(id);
  }
}

export function newId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Title from the first non-empty line, trimmed to a sensible length. */
export function titleFromText(text: string): string {
  const line = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /[\p{L}\p{N}]/u.test(l));
  if (!line) return 'Untitled';
  const clean = line.replace(/\s+/g, ' ');
  if (clean.length <= 80) return clean;
  const cut = clean.slice(0, 80);
  const space = cut.lastIndexOf(' ');
  return `${(space > 40 ? cut.slice(0, space) : cut).replace(/[,;:.\s]+$/, '')}…`;
}
