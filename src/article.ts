import { newId, titleFromText, type Article, type ArticleSource } from './store/library';
import type { Settings } from './store/settings';
import { cleanupText } from './text/cleanup';
import { countWords } from './text/segment';

/** The text that will actually be read, given the cleanup settings. */
export function prepareBody(raw: string, settings: Pick<Settings, 'cleanup' | 'urlMode'>): { body: string; cleaned: boolean } {
  if (!settings.cleanup) return { body: raw, cleaned: false };
  return { body: cleanupText(raw, { urls: settings.urlMode }).text, cleaned: true };
}

export function createArticle(
  raw: string,
  settings: Pick<Settings, 'cleanup' | 'urlMode'>,
  extra: { title?: string; source?: ArticleSource } = {},
): Article {
  const { body, cleaned } = prepareBody(raw, settings);
  const now = Date.now();
  return {
    id: newId(),
    title: extra.title?.trim() || titleFromText(body || raw),
    text: raw,
    body,
    cleaned,
    source: extra.source,
    createdAt: now,
    updatedAt: now,
    lastReadAt: null,
    position: 0,
    segmentCount: 0,
    progress: 0,
    finished: false,
    wordCount: countWords(body),
  };
}
