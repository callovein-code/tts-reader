/**
 * Import an article from a URL:
 *   1. direct fetch + Readability (works when the site allows CORS),
 *   2. the configurable fallback reader endpoint (default r.jina.ai, which
 *      returns clean Markdown; an endpoint returning HTML, such as a CORS
 *      proxy, also works and is run through Readability),
 *   3. otherwise a friendly error suggesting copy & paste.
 */

export interface ImportedArticle {
  title: string;
  text: string;
  url: string;
  via: 'direct' | 'fallback';
  /** Host of the fallback service, when used. */
  service?: string;
}

export interface FetchArticleOptions {
  fallbackEnabled: boolean;
  fallbackEndpoint: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export class ImportError extends Error {
  constructor(
    message: string,
    readonly kind: 'invalid-url' | 'blocked' | 'empty' | 'aborted',
  ) {
    super(message);
    this.name = 'ImportError';
  }
}

const MIN_TEXT_LENGTH = 200;

export function normaliseUrl(input: string): string {
  let s = input.trim();
  if (!s) throw new ImportError('Paste an article link first.', 'invalid-url');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let url: URL;
  try {
    url = new URL(s);
  } catch {
    throw new ImportError("That doesn't look like a web address.", 'invalid-url');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ImportError('Only http:// and https:// links can be imported.', 'invalid-url');
  }
  return url.href;
}

/** Build the fallback request URL. Supports `{url}` / `{encodedUrl}` placeholders; otherwise appends the URL. */
export function buildFallbackUrl(endpoint: string, url: string): string {
  const e = endpoint.trim();
  if (e.includes('{encodedUrl}')) return e.replace('{encodedUrl}', encodeURIComponent(url));
  if (e.includes('{url}')) return e.replace('{url}', url);
  return e + url;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

async function fetchText(url: string, opts: FetchArticleOptions): Promise<{ body: string; type: string }> {
  const doFetch = opts.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? 20000);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onAbort);
  try {
    const res = await doFetch(url, { signal: controller.signal, redirect: 'follow', credentials: 'omit' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { body: await res.text(), type: res.headers.get('content-type') ?? '' };
  } finally {
    clearTimeout(timeout);
    opts.signal?.removeEventListener('abort', onAbort);
  }
}

function looksLikeHtml(body: string, type: string): boolean {
  return /html|xml/i.test(type) || /^\s*<(?:!doctype|html|head|body)/i.test(body);
}

/** Convert Readability's HTML output to plain text with blank lines between blocks. */
export function htmlToText(html: string): string {
  const doc = new DOMParser().parseFromString(`<!doctype html><body>${html}</body>`, 'text/html');
  doc.querySelectorAll('script, style, noscript, figure img, svg, button, form').forEach((el) => el.remove());
  // Footnote superscripts like <sup>[3]</sup> or <sup>3</sup> would otherwise glue onto words.
  doc.querySelectorAll('sup').forEach((el) => {
    if (/^\s*\[?\s*[\d,\s–-]+\]?\s*$/.test(el.textContent ?? '')) el.remove();
  });
  doc.querySelectorAll('br').forEach((br) => br.replaceWith(doc.createTextNode('\n')));
  const BLOCK = 'p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, figcaption, dt, dd, td, th';
  const blocks = Array.from(doc.body.querySelectorAll(BLOCK)).filter((el) => !el.querySelector(BLOCK));
  const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
  if (!blocks.length) return clean(doc.body.textContent ?? '');
  return blocks
    .map((el) => clean(el.textContent ?? ''))
    .filter(Boolean)
    .join('\n\n');
}

async function readabilityExtract(html: string, url: string): Promise<{ title: string; text: string } | null> {
  const { Readability } = await import('@mozilla/readability');
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const base = doc.createElement('base');
  base.href = url;
  doc.head?.prepend(base);
  const pageTitle = (doc.title || '').trim();
  const article = new Readability(doc).parse();
  if (!article?.content) return null;
  const text = htmlToText(article.content);
  return { title: (article.title || pageTitle || '').trim(), text };
}

/** Strip Markdown syntax so it reads naturally. */
export function markdownToText(md: string): string {
  return (
    md
      .replace(/\r\n?/g, '\n')
      // protect backslash-escaped characters from the rules below; restored at the end
      .replace(/\\([\\`*_{}[\]()#+\-.!>|~])/g, (_m, c: string) => `${c.charCodeAt(0)}`)
      // fenced code: keep the content, drop the fences
      .replace(/^```.*$/gm, '')
      // linked images, then images
      .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
      .replace(/!\[[^\]]*\]\((?:[^()]|\([^)]*\))*\)/g, '')
      // links → their text (allowing one level of nested brackets, e.g. Wikipedia's [[1]](#cite))
      .replace(/\[((?:[^[\]]|\[[^\]]*\])*)\]\((?:[^()]|\([^)]*\))*\)/g, '$1')
      // reference-style link definitions
      .replace(/^[ \t]*\[[^\]]+\]:[ \t]+\S+.*$/gm, '')
      // horizontal rules and setext underlines
      .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, '')
      .replace(/^[ \t]*=+[ \t]*$/gm, '')
      // headings, blockquotes, bullets
      .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
      .replace(/[ \t]+#+[ \t]*$/gm, '')
      .replace(/^[ \t]{0,3}>[ \t]?/gm, '')
      .replace(/^[ \t]*[-*+][ \t]+/gm, '')
      // tables: drop separator rows, turn pipes into spaces
      .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/gm, '')
      .replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_m, row: string) => row.split('|').map((c) => c.trim()).join(', '))
      // emphasis and inline code
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
      .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, '$1$2')
      .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, '$1$2')
      .replace(/~~(.+?)~~/g, '$1')
      .replace(/`([^`\n]+)`/g, '$1')
      // stray HTML tags, then restore escaped characters
      .replace(/<\/?[a-z][^>]*>/gi, '')
      .replace(/(\d+)/g, (_m, code: string) => String.fromCharCode(Number(code)))
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

/** Parse r.jina.ai-style output ("Title: …", "URL Source: …", "Markdown Content: …"). */
export function parseReaderText(raw: string): { title: string; text: string } {
  const title = raw.match(/^Title:\s*(.+)$/m)?.[1].trim() ?? '';
  const marker = raw.match(/^Markdown Content:\s*$/m);
  let content = raw;
  if (marker && marker.index !== undefined) content = raw.slice(marker.index + marker[0].length);
  else content = raw.replace(/^(?:Title|URL Source|Published Time|Warning):.*$/gm, '');
  return { title, text: markdownToText(content) };
}

function withTitle(title: string, text: string): string {
  if (!title) return text;
  const head = text.slice(0, title.length + 20).toLowerCase();
  return head.includes(title.toLowerCase()) ? text : `${title}\n\n${text}`;
}

export async function fetchArticle(input: string, opts: FetchArticleOptions): Promise<ImportedArticle> {
  const url = normaliseUrl(input);
  const host = hostOf(url);

  // 1. Direct fetch.
  try {
    const { body, type } = await fetchText(url, opts);
    if (looksLikeHtml(body, type)) {
      const parsed = await readabilityExtract(body, url);
      if (parsed && parsed.text.length >= MIN_TEXT_LENGTH) {
        const title = parsed.title || host;
        return { title, text: withTitle(parsed.title, parsed.text), url, via: 'direct' };
      }
    } else if (body.trim().length >= MIN_TEXT_LENGTH) {
      return { title: host, text: body, url, via: 'direct' };
    }
  } catch (err) {
    if (opts.signal?.aborted) throw new ImportError('Import cancelled.', 'aborted');
    // Most likely CORS; fall through to the fallback.
    console.info('Direct fetch failed, trying fallback.', err);
  }

  // 2. Fallback reader endpoint.
  if (opts.fallbackEnabled && opts.fallbackEndpoint.trim()) {
    const endpoint = buildFallbackUrl(opts.fallbackEndpoint, url);
    const service = hostOf(endpoint);
    try {
      const { body, type } = await fetchText(endpoint, opts);
      const parsed = looksLikeHtml(body, type) ? await readabilityExtract(body, url) : parseReaderText(body);
      if (parsed && parsed.text.trim().length >= MIN_TEXT_LENGTH) {
        return {
          title: parsed.title || host,
          text: withTitle(parsed.title, parsed.text),
          url,
          via: 'fallback',
          service,
        };
      }
    } catch (err) {
      if (opts.signal?.aborted) throw new ImportError('Import cancelled.', 'aborted');
      console.info('Fallback reader failed.', err);
    }
  }

  // 3. Give up kindly.
  throw new ImportError(
    `Couldn't get the article from ${host} — the site may block apps like this one from reading it. ` +
      'Open the page in your browser, select and copy the text, and paste it into the box above instead.',
    'blocked',
  );
}
