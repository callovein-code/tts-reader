/**
 * Text cleanup applied before sentence splitting: removes boilerplate lines
 * (ads, newsletter prompts, share buttons), footnote markers and bare URLs,
 * and normalises whitespace. Returns a report so the UI can show what was removed.
 */

export type UrlMode = 'link' | 'drop' | 'keep';

export interface CleanupOptions {
  /** What to do with bare URLs: say "link", drop them, or leave them. */
  urls?: UrlMode;
}

export interface CleanupResult {
  text: string;
  /** Whole lines that were removed (deduplicated, in order of first appearance). */
  removedLines: string[];
  footnotes: number;
  urls: number;
}

/** Lines matching any of these (after trimming) are removed. Only checked for short lines. */
const JUNK_LINES: RegExp[] = [
  /^advertisements?:?$/i,
  /^(?:story continues below(?: advertisement)?|article continues below(?: advertisement)?)$/i,
  /^(?:sponsored|sponsored content|paid content|promoted|partner content|paid post)$/i,
  /^subscribe\b.{0,80}$/i,
  /^(?:sign up|signup|subscribe|register)\b.{0,80}\bnewsletters?\b.{0,80}$/i,
  /^(?:get|join) (?:our|the) (?:free )?newsletters?\b.{0,80}$/i,
  /^read more\b.{0,120}$/i,
  /^(?:continue reading|keep reading|read the full (?:story|article)|read next|recommended(?: for you)?|most (?:read|popular)|you may also like|more from)\b.{0,100}$/i,
  /^share (?:this|on|via)\b.{0,80}$/i,
  /^related(?:\s+[\p{L}-]+){0,2}\s*:.*$/iu,
  /^related(?: (?:articles?|stories|posts|content|reading|coverage))?$/i,
  /^(?:click|tap) here\b.{0,100}$/i,
  /^(?:skip to (?:main )?content|back to top|scroll to top|jump to)\b.{0,40}$/i,
  /^(?:follow|like) us on\b.{0,80}$/i,
  /^(?:listen to this article|\d+\s*min(?:ute)?s? read)\.?$/i,
  /^(?:print|email|share|tweet|facebook|twitter|x|linkedin|whatsapp|pinterest|reddit|copy link|copied!?)$/i,
  /^(?:photo|image|photograph|picture|illustration|credit|video)s?(?: credit)?:\s.{0,120}$/i,
];

const MAX_JUNK_LINE = 160;

/** Bracketed footnote/citation markers: [1], [2, 3], [12–14], [a], [citation needed], [edit] … */
const FOOTNOTE_BRACKETS =
  /\s?\[(?:\d+(?:\s*[,–—-]\s*\d+)*|[a-z]|note \d+|nb \d+|n \d+|citation needed|clarification needed|verification needed|better source needed|failed verification|dubious(?: – discuss)?|according to whom\?|by whom\?|when\?|which\?|who\?|where\?|original research\?|update|edit|page needed|full citation needed)\]/gi;

/** Superscript digits used as footnote markers, after punctuation or a word of 3+ letters (so m² / km² survive). */
const FOOTNOTE_SUPERSCRIPT = /(?<=[.,;:!?"'”’)\]]|\p{L}{3})[¹²³⁰⁴-⁹]+/gu;

const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'“”‘’]+/gi;

function isJunkLine(line: string): boolean {
  const t = line.trim();
  if (!t || t.length > MAX_JUNK_LINE) return false;
  return JUNK_LINES.some((re) => re.test(t));
}

/**
 * Join hard-wrapped lines into paragraphs. Blank lines separate paragraphs.
 * Without blank lines, decide whether lines are paragraphs (most end in
 * punctuation) or a hard-wrapped block (most don't).
 */
export function normaliseParagraphs(text: string): string {
  const t = text.replace(/\r\n?/g, '\n').trim();
  if (!t) return '';
  let paras: string[];
  if (/\n[ \t]*\n/.test(t)) {
    paras = t.split(/\n[ \t]*(?:\n[ \t]*)+/);
  } else {
    const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
    const unterminated = lines.filter((l) => !/[.!?:;"'”’)\]…]$/.test(l)).length;
    const wrapped = lines.length >= 3 && unterminated / lines.length > 0.6;
    paras = wrapped ? [lines.join('\n')] : lines;
  }
  return paras
    .map((p) => p.replace(/[ \t]*\n[ \t]*/g, ' ').replace(/[ \t]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n\n');
}

export function cleanupText(raw: string, opts: CleanupOptions = {}): CleanupResult {
  const urlMode = opts.urls ?? 'link';
  let text = raw
    .replace(/\r\n?/g, '\n')
    .replace(/[​-‍⁠﻿­]/g, '')
    .replace(/[   ]/g, ' ');

  // 1. Boilerplate lines.
  const removed: string[] = [];
  const seen = new Set<string>();
  text = text
    .split('\n')
    .filter((line) => {
      if (!isJunkLine(line)) return true;
      const t = line.trim();
      if (!seen.has(t.toLowerCase())) {
        seen.add(t.toLowerCase());
        removed.push(t);
      }
      return false;
    })
    .join('\n');

  // 2. Footnote markers.
  let footnotes = 0;
  text = text.replace(FOOTNOTE_BRACKETS, () => {
    footnotes++;
    return '';
  });
  text = text.replace(FOOTNOTE_SUPERSCRIPT, () => {
    footnotes++;
    return '';
  });

  // 3. Bare URLs.
  let urls = 0;
  if (urlMode !== 'keep') {
    text = text.replace(URL_RE, (match) => {
      urls++;
      const trailing = match.match(/[.,;:!?)\]}'"]+$/)?.[0] ?? '';
      // Keep a closing paren only if it isn't part of the URL's own balanced parens.
      const body = match.slice(0, match.length - trailing.length);
      const opens = (body.match(/\(/g) || []).length;
      const closes = (body.match(/\)/g) || []).length;
      let keepTrailing = trailing;
      if (opens > closes && trailing.startsWith(')')) keepTrailing = trailing.slice(1);
      return (urlMode === 'link' ? 'link' : '') + keepTrailing;
    });
    text = text.replace(/\(\s*\)|\[\s*\]/g, '');
  }

  // 4. Whitespace and paragraphs.
  text = normaliseParagraphs(text);
  text = text
    .replace(/[ \t]+([,.;])/g, '$1')
    .replace(/([,;])(?=[,;.])/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { text, removedLines: removed, footnotes, urls };
}
