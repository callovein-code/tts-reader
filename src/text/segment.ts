/**
 * Paragraph and sentence splitting.
 *
 * Each sentence becomes one utterance, so splitting has to be reliable:
 * Intl.Segmenter does the heavy lifting where available, with a regex
 * fallback, and a merge pass fixes the common false breaks (abbreviations,
 * initials, ellipses followed by lowercase). Very long sentences are split
 * further at commas/semicolons so no single utterance runs too long.
 */

export interface Segment {
  /** Position in the flat list of segments. */
  index: number;
  /** Index of the paragraph this segment belongs to. */
  paragraph: number;
  /** Text as displayed and spoken. */
  text: string;
}

export interface SegmentedText {
  segments: Segment[];
  /** Segment index of the first segment of each paragraph. */
  paragraphStarts: number[];
}

export interface SegmentOptions {
  locale?: string;
  /** Force the regex fallback (used by tests). */
  useSegmenter?: boolean;
  /** Split sentences longer than this many characters. */
  maxChunk?: number;
}

export const MAX_CHUNK = 250;

/** Titles are almost always followed by a name, so never end a sentence on them. */
const TITLES = new Set([
  'mr', 'mrs', 'ms', 'mx', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'ft', 'gen', 'col', 'lt', 'maj',
  'sgt', 'capt', 'cmdr', 'adm', 'gov', 'sen', 'rep', 'rev', 'hon', 'pres', 'supt', 'messrs', 'mme',
  'mlle', 'fr', 'insp', 'det', 'atty', 'esq',
]);

/** Abbreviations that rarely end a sentence. */
const NON_TERMINAL = new Set(['vs', 'cf', 'approx', 'viz', 'al', 'resp', 'incl', 'ca', 'circa']);

/** Abbreviations that are followed by a number ("No. 5", "p. 12", "Fig. 3"). */
const NUMBERED = new Set(['no', 'nos', 'vol', 'vols', 'p', 'pp', 'fig', 'figs', 'ch', 'chap', 'sec', 'art', 'op', 'ed', 'eq', 'pt']);

const HAS_WORD = /[\p{L}\p{N}]/u;

/** Split text into paragraphs. Blank lines separate paragraphs; if there are none, each line is one. */
export function splitParagraphs(text: string): string[] {
  const t = text.replace(/\r\n?/g, '\n').trim();
  if (!t) return [];
  const blocks = /\n[ \t]*\n/.test(t) ? t.split(/\n[ \t]*(?:\n[ \t]*)+/) : t.split('\n');
  return blocks
    .map((b) => b.replace(/[ \t ]*\n[ \t ]*/g, ' ').replace(/[ \t ]+/g, ' ').trim())
    .filter(Boolean);
}

const segmenterCache = new Map<string, Intl.Segmenter>();

function getSegmenter(locale: string | undefined): Intl.Segmenter | null {
  if (typeof Intl === 'undefined' || typeof Intl.Segmenter !== 'function') return null;
  const key = locale ?? '';
  let seg = segmenterCache.get(key);
  if (!seg) {
    try {
      seg = new Intl.Segmenter(locale, { granularity: 'sentence' });
    } catch {
      seg = new Intl.Segmenter(undefined, { granularity: 'sentence' });
    }
    segmenterCache.set(key, seg);
  }
  return seg;
}

/** Regex-based sentence splitter, used where Intl.Segmenter isn't available. */
export function regexSentences(paragraph: string): string[] {
  const out: string[] = [];
  // Terminal punctuation, optional closing quotes/brackets, then whitespace.
  // CJK full stops break even without following whitespace.
  const re = /[.!?…]+["'”’)\]»]*\s+|[。！？]+["'”’」』)]*\s*/gu;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(paragraph))) {
    const end = m.index + m[0].length;
    if (end >= paragraph.length) break;
    out.push(paragraph.slice(last, end));
    last = end;
  }
  out.push(paragraph.slice(last));
  return out;
}

/** ICU doesn't treat "…" as a sentence end; split after it when a capitalised sentence follows. */
function splitAfterEllipsis(segment: string): string[] {
  return segment.split(/(?<=(?:…|\.\.\.)["'”’)\]]*\s+)(?=["'“‘(]?\p{Lu})/u);
}

function lastWord(s: string): string {
  const m = s.match(/(\S+)$/);
  return m ? m[1].replace(/^["'“‘(\[«]+/, '') : '';
}

/** Should `next` be glued onto `prev` because the break between them is a false one? */
export function shouldMerge(prev: string, next: string): boolean {
  const p = prev.trimEnd();
  const n = next.trimStart();
  if (!n || !p) return true;
  // Pure punctuation (stray closing quote, dash) belongs to the previous sentence.
  if (!HAS_WORD.test(n)) return true;
  // A sentence doesn't start with a lowercase letter ("Wait... what?", "e.g. this").
  if (/^["'“‘(\[]?\p{Ll}/u.test(n)) return true;

  const w = lastWord(p);
  if (!w.endsWith('.')) return false;
  const core = w.slice(0, -1);
  const lower = core.toLowerCase();
  if (TITLES.has(lower) || NON_TERMINAL.has(lower)) return true;
  if (NUMBERED.has(lower) && /^\d/.test(n)) return true;
  // Initialisms like "U.S.", "e.g.", "i.e.", "a.m."
  if (/^(?:\p{L}\.)+\p{L}$/u.test(core)) return true;
  // A single initial ("J. R. R. Tolkien").
  if (/^\p{Lu}$/u.test(core)) return true;
  return false;
}

function mergeFalseBreaks(parts: string[]): string[] {
  const out: string[] = [];
  for (const part of parts) {
    if (!part.trim()) {
      if (out.length) out[out.length - 1] += part;
      continue;
    }
    if (out.length && shouldMerge(out[out.length - 1], part)) {
      const prev = out[out.length - 1];
      out[out.length - 1] = /\s$/.test(prev) || /^\s/.test(part) ? prev + part : `${prev} ${part}`;
    } else {
      out.push(part);
    }
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

/** Split one paragraph into sentences. */
export function splitSentences(paragraph: string, opts: SegmentOptions = {}): string[] {
  const text = paragraph.trim();
  if (!text) return [];
  const segmenter = opts.useSegmenter === false ? null : getSegmenter(opts.locale);
  const raw = segmenter
    ? Array.from(segmenter.segment(text), (s) => s.segment).flatMap(splitAfterEllipsis)
    : regexSentences(text);
  return mergeFalseBreaks(raw);
}

/**
 * Split an over-long sentence into chunks of at most `max` characters,
 * preferring breaks after semicolons/colons/dashes, then commas, then spaces.
 */
export function splitLong(sentence: string, max = MAX_CHUNK): string[] {
  const s = sentence.trim();
  if (s.length <= max) return [s];
  const min = Math.min(60, Math.floor(max / 3));
  const parts: string[] = [];
  let rest = s;
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    let cut = -1;
    for (const re of [/[;:]\s+|\s[—–-]\s+|—/g, /,\s+/g]) {
      let m: RegExpExecArray | null;
      let best = -1;
      re.lastIndex = 0;
      while ((m = re.exec(window))) {
        const end = m.index + m[0].length;
        if (end >= min && end <= max) best = end;
      }
      // Only accept a weaker break (comma) if it isn't tiny compared to the window.
      if (best >= min) {
        cut = best;
        break;
      }
    }
    if (cut < 0) {
      const space = window.lastIndexOf(' ');
      cut = space >= min ? space + 1 : max;
    }
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) {
    // Avoid a tiny dangling tail: glue it to the previous chunk if that still fits loosely.
    if (rest.length < 25 && parts.length && parts[parts.length - 1].length + rest.length + 1 <= max * 1.2) {
      parts[parts.length - 1] += ` ${rest}`;
    } else {
      parts.push(rest);
    }
  }
  return parts.filter(Boolean);
}

/** Full pipeline: paragraphs → sentences → chunks. Segments without any letters or digits are dropped. */
export function segmentText(text: string, opts: SegmentOptions = {}): SegmentedText {
  const max = opts.maxChunk ?? MAX_CHUNK;
  const segments: Segment[] = [];
  const paragraphStarts: number[] = [];
  for (const para of splitParagraphs(text)) {
    const pieces = splitSentences(para, opts)
      .flatMap((s) => splitLong(s, max))
      .filter((s) => HAS_WORD.test(s));
    if (!pieces.length) continue;
    const paragraph = paragraphStarts.length;
    paragraphStarts.push(segments.length);
    for (const piece of pieces) segments.push({ index: segments.length, paragraph, text: piece });
  }
  return { segments, paragraphStarts };
}

export function countWords(text: string): number {
  const m = text.match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu);
  return m ? m.length : 0;
}

/** Words per minute at 1× speed, used for time estimates. */
export const WORDS_PER_MINUTE = 170;

export function estimateMinutes(words: number, rate: number): number {
  return words / (WORDS_PER_MINUTE * Math.max(0.1, rate));
}

export function formatDuration(minutes: number): string {
  if (!isFinite(minutes) || minutes <= 0) return '0 min';
  if (minutes < 1) return 'under 1 min';
  const total = Math.round(minutes);
  if (total < 60) return `${total} min`;
  const h = Math.floor(total / 60);
  const m = total % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
