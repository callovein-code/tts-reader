import { describe, expect, it, vi } from 'vitest';
import {
  buildFallbackUrl,
  fetchArticle,
  ImportError,
  markdownToText,
  normaliseUrl,
  parseReaderText,
} from '../src/import/fetchArticle';

describe('normaliseUrl', () => {
  it('adds https:// when missing', () => {
    expect(normaliseUrl('example.com/post')).toBe('https://example.com/post');
  });
  it('rejects non-http schemes and junk', () => {
    expect(() => normaliseUrl('ftp://example.com')).toThrow(ImportError);
    expect(() => normaliseUrl('')).toThrow(ImportError);
  });
});

describe('buildFallbackUrl', () => {
  it('appends the URL by default (r.jina.ai style)', () => {
    expect(buildFallbackUrl('https://r.jina.ai/', 'https://example.com/a')).toBe('https://r.jina.ai/https://example.com/a');
  });
  it('supports {url} and {encodedUrl} placeholders', () => {
    expect(buildFallbackUrl('https://proxy.test/?u={encodedUrl}', 'https://a.com/?x=1')).toBe(
      'https://proxy.test/?u=https%3A%2F%2Fa.com%2F%3Fx%3D1',
    );
    expect(buildFallbackUrl('https://proxy.test/{url}/raw', 'https://a.com')).toBe('https://proxy.test/https://a.com/raw');
  });
});

describe('reader-service parsing', () => {
  const sample = [
    'Title: A Great Article',
    '',
    'URL Source: https://example.com/a',
    '',
    'Markdown Content:',
    '# A Great Article',
    '',
    'Some **bold** and _italic_ text with a [link](https://x.com/y) and ![img](https://x.com/i.png).',
    '',
    '* First point',
    '* Second point',
    '',
    '---',
    '',
    '> A quote here.',
  ].join('\n');

  it('extracts the title and strips Markdown', () => {
    const { title, text } = parseReaderText(sample);
    expect(title).toBe('A Great Article');
    expect(text).toBe(
      [
        'A Great Article',
        '',
        'Some bold and italic text with a link and .',
        '',
        'First point',
        'Second point',
        '',
        'A quote here.',
      ].join('\n'),
    );
  });

  it('unwraps nested-bracket links like Wikipedia footnotes and unescapes Markdown', () => {
    expect(markdownToText('Into speech.[[1]](https://en.wikipedia.org/wiki/X#cite_note-1) The \\*end\\*.')).toBe(
      'Into speech.[1] The *end*.',
    );
  });

  it('handles tables and inline code', () => {
    expect(markdownToText('| a | b |\n|---|---|\n| 1 | 2 |\n\nUse `npm test` now.')).toBe('a, b\n\n1, 2\n\nUse npm test now.');
  });
});

describe('fetchArticle', () => {
  const longText = 'This is a sentence of the article. '.repeat(20);

  it('uses the fallback when the direct fetch fails (CORS), and says so', async () => {
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.startsWith('https://r.jina.ai/')) {
        return new Response(`Title: Hello\n\nMarkdown Content:\n${longText}`, {
          headers: { 'content-type': 'text/plain' },
        });
      }
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;

    const result = await fetchArticle('https://blocked.example/post', {
      fallbackEnabled: true,
      fallbackEndpoint: 'https://r.jina.ai/',
      fetchImpl,
    });
    expect(result.via).toBe('fallback');
    expect(result.service).toBe('r.jina.ai');
    expect(result.title).toBe('Hello');
    expect(result.text.startsWith('Hello\n\nThis is a sentence')).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('gives a friendly error when both fail', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    await expect(
      fetchArticle('https://blocked.example/post', { fallbackEnabled: true, fallbackEndpoint: 'https://r.jina.ai/', fetchImpl }),
    ).rejects.toThrow(/copy the text, and paste it/);
  });

  it('does not call the fallback when it is turned off', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as unknown as typeof fetch;
    await expect(
      fetchArticle('https://blocked.example/post', { fallbackEnabled: false, fallbackEndpoint: 'https://r.jina.ai/', fetchImpl }),
    ).rejects.toBeInstanceOf(ImportError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
