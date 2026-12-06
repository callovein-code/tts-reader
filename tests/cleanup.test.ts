import { describe, expect, it } from 'vitest';
import { cleanupText, normaliseParagraphs } from '../src/text/cleanup';

describe('cleanupText', () => {
  it('removes boilerplate lines', () => {
    const input = [
      'The real first paragraph.',
      '',
      'Advertisement',
      '',
      'Sponsored',
      'Subscribe now for $1',
      'Sign up for our newsletter to get the latest',
      'Read more: Ten things you missed',
      'Share this article',
      'Related: Another story entirely',
      '',
      'The real second paragraph.',
    ].join('\n');
    const result = cleanupText(input);
    expect(result.text).toBe('The real first paragraph.\n\nThe real second paragraph.');
    expect(result.removedLines).toEqual([
      'Advertisement',
      'Sponsored',
      'Subscribe now for $1',
      'Sign up for our newsletter to get the latest',
      'Read more: Ten things you missed',
      'Share this article',
      'Related: Another story entirely',
    ]);
  });

  it('keeps real sentences that merely contain those words', () => {
    const input = 'Readers who subscribe to the idea of reading more will share this view.';
    expect(cleanupText(input).text).toBe(input);
    expect(cleanupText('Subscribers grew by 10% last year.').text).toBe('Subscribers grew by 10% last year.');
  });

  it('removes footnote markers', () => {
    const result = cleanupText('Water boils at 100 °C.[1] Ice melts[2][3] at 0 °C [citation needed]. Done[a].');
    expect(result.text).toBe('Water boils at 100 °C. Ice melts at 0 °C. Done.');
    expect(result.footnotes).toBe(5);
  });

  it('removes superscript footnotes but keeps units like m²', () => {
    const result = cleanupText('This claim is disputed.¹ The room is 20 m² in size.');
    expect(result.text).toBe('This claim is disputed. The room is 20 m² in size.');
  });

  it('replaces bare URLs with "link" by default', () => {
    const result = cleanupText('See https://example.com/a?b=1. Or www.example.org for more.');
    expect(result.text).toBe('See link. Or link for more.');
    expect(result.urls).toBe(2);
  });

  it('can drop URLs or keep them', () => {
    expect(cleanupText('Details (https://example.com) are here.', { urls: 'drop' }).text).toBe('Details are here.');
    expect(cleanupText('Go to https://example.com now.', { urls: 'keep' }).text).toBe('Go to https://example.com now.');
  });

  it('keeps balanced parentheses inside URLs', () => {
    expect(cleanupText('See https://en.wikipedia.org/wiki/Foo_(bar) for details.').text).toBe('See link for details.');
  });

  it('collapses whitespace and joins line breaks inside paragraphs', () => {
    const result = cleanupText('This   is\na wrapped\nparagraph.\n\n\n\nNext   one.');
    expect(result.text).toBe('This is a wrapped paragraph.\n\nNext one.');
  });

  it('removes invisible characters and non-breaking spaces', () => {
    expect(cleanupText('Zero​width space and soft­hyphen.').text).toBe('Zerowidth space and softhyphen.');
  });
});

describe('normaliseParagraphs', () => {
  it('treats lines as paragraphs when most end with punctuation', () => {
    expect(normaliseParagraphs('One sentence.\nAnother sentence.\nA third.')).toBe(
      'One sentence.\n\nAnother sentence.\n\nA third.',
    );
  });

  it('joins hard-wrapped text when most lines do not end with punctuation', () => {
    const wrapped = 'This text was wrapped at a fixed\nwidth so the lines break in the\nmiddle of sentences like this one.';
    expect(normaliseParagraphs(wrapped)).toBe(
      'This text was wrapped at a fixed width so the lines break in the middle of sentences like this one.',
    );
  });
});
