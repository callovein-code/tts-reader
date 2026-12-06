import { clampRate } from '../engine/SpeechEngine';
import type { UrlMode } from '../text/cleanup';

export type ThemeSetting = 'system' | 'light' | 'dark';

export interface Settings {
  /** Chosen voice id; null = browser default. */
  voiceId: string | null;
  rate: number;
  cleanup: boolean;
  urlMode: UrlMode;
  fallbackEnabled: boolean;
  fallbackEndpoint: string;
  autoScroll: boolean;
  keepAwake: boolean;
  theme: ThemeSetting;
  /** Reading view text size in px. */
  textSize: number;
}

export const DEFAULT_FALLBACK_ENDPOINT = 'https://r.jina.ai/';

export const DEFAULT_SETTINGS: Settings = {
  voiceId: null,
  rate: 1,
  cleanup: true,
  urlMode: 'link',
  fallbackEnabled: true,
  fallbackEndpoint: DEFAULT_FALLBACK_ENDPOINT,
  autoScroll: true,
  keepAwake: true,
  theme: 'system',
  textSize: 19,
};

export const TEXT_SIZE_MIN = 14;
export const TEXT_SIZE_MAX = 30;

const KEY = 'tts-reader:settings';

function safeGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage unavailable (private mode, quota) — settings just won't persist */
  }
}

export function sanitizeSettings(input: Partial<Settings> | null | undefined): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(input ?? {}) };
  return {
    voiceId: typeof s.voiceId === 'string' && s.voiceId ? s.voiceId : null,
    rate: clampRate(Number(s.rate)),
    cleanup: s.cleanup !== false,
    urlMode: s.urlMode === 'drop' || s.urlMode === 'keep' ? s.urlMode : 'link',
    fallbackEnabled: s.fallbackEnabled !== false,
    fallbackEndpoint: typeof s.fallbackEndpoint === 'string' ? s.fallbackEndpoint.trim() : DEFAULT_FALLBACK_ENDPOINT,
    autoScroll: s.autoScroll !== false,
    keepAwake: s.keepAwake !== false,
    theme: s.theme === 'light' || s.theme === 'dark' ? s.theme : 'system',
    textSize: Math.min(TEXT_SIZE_MAX, Math.max(TEXT_SIZE_MIN, Math.round(Number(s.textSize) || DEFAULT_SETTINGS.textSize))),
  };
}

export class SettingsStore {
  private value: Settings;
  private listeners = new Set<(s: Settings, changed: Partial<Settings>) => void>();

  constructor() {
    let parsed: Partial<Settings> | null = null;
    try {
      parsed = JSON.parse(safeGet(KEY) ?? 'null');
    } catch {
      parsed = null;
    }
    this.value = sanitizeSettings(parsed);
  }

  get(): Settings {
    return this.value;
  }

  update(patch: Partial<Settings>): void {
    const next = sanitizeSettings({ ...this.value, ...patch });
    const changed: Partial<Settings> = {};
    for (const key of Object.keys(next) as (keyof Settings)[]) {
      if (next[key] !== this.value[key]) (changed as Record<string, unknown>)[key] = next[key];
    }
    if (!Object.keys(changed).length) return;
    this.value = next;
    safeSet(KEY, JSON.stringify(next));
    this.listeners.forEach((l) => l(next, changed));
  }

  subscribe(listener: (s: Settings, changed: Partial<Settings>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** Small key/value helpers for non-settings state (last article, position backup). */
export const kv = {
  get<T>(key: string): T | null {
    try {
      const raw = safeGet(`tts-reader:${key}`);
      return raw ? (JSON.parse(raw) as T) : null;
    } catch {
      return null;
    }
  },
  set(key: string, value: unknown): void {
    safeSet(`tts-reader:${key}`, JSON.stringify(value));
  },
  remove(key: string): void {
    try {
      localStorage.removeItem(`tts-reader:${key}`);
    } catch {
      /* ignore */
    }
  },
};
