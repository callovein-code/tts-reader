import { describe, expect, it } from 'vitest';
import {
  countWords,
  estimateMinutes,
  formatDuration,
  segmentText,
  splitLong,
  splitParagraphs,
  splitSentences,
} from '../src/text/segment';

// Run every sentence test against both Intl.Segmenter and the regex fallback.
const modes = [
  { name: 'Intl.Segmenter', opts: { locale: 'en', useSegmenter: true } },
  { name: 'regex fallback', opts: { locale: 'en', useSegmenter: false } },
];

describe.each(modes)('splitSentences ($name)', ({ opts }) => {
  const split = (s: string) => splitSentences(s, opts);

  it('splits simple sentences', () => {
    expect(split('One. Two! Three? Four.')).toEqual(['One.', 'Two!', 'Three?', 'Four.']);
  });

  it('keeps titles like Dr. and Mr. with the name', () => {
    expect(split('Dr. Smith arrived late. Mr. Jones and Mrs. Patel waited.')).toEqual([
      'Dr. Smith arrived late.',
      'Mr. Jones and Mrs. Patel waited.',
    ]);
  });

  it('does not split on e.g. and i.e.', () => {
    expect(split('Bring fruit, e.g. Apples or pears. It helps, i.e. You feel better.')).toEqual([
      'Bring fruit, e.g. Apples or pears.',
      'It helps, i.e. You feel better.',
    ]);
    expect(split('Some fruit, e.g. apples, is fine. Done.')).toEqual(['Some fruit, e.g. apples, is fine.', 'Done.']);
  });

  it('does not split on U.S. and similar initialisms', () => {
    expect(split('The U.S. Army moved in. Then it left.')).toEqual(['The U.S. Army moved in.', 'Then it left.']);
    expect(split('He met J. R. R. Tolkien once. It was brief.')).toEqual(['He met J. R. R. Tolkien once.', 'It was brief.']);
  });

  it('keeps decimals and version numbers intact', () => {
    expect(split('Pi is about 3.14 and e is 2.718. Prices rose 4.5% in 2024.')).toEqual([
      'Pi is about 3.14 and e is 2.718.',
      'Prices rose 4.5% in 2024.',
    ]);
  });

  it('keeps closing quotes with their sentence', () => {
    expect(split('She said, "Stop right there." Then she left.')).toEqual([
      'She said, "Stop right there."',
      'Then she left.',
    ]);
    expect(split('“Is it true?” he asked. “Yes.”')).toEqual(['“Is it true?” he asked.', '“Yes.”']);
  });

  it('handles ellipses', () => {
    expect(split('Wait... what happened? Nothing… Really.')).toEqual(['Wait... what happened?', 'Nothing…', 'Really.']);
  });

  it('keeps "No. 5" and "p. 12" together', () => {
    expect(split('See No. 5 on the list. Also p. 12 of the book.')).toEqual([
      'See No. 5 on the list.',
      'Also p. 12 of the book.',
    ]);
  });

  it('handles text without a final full stop', () => {
    expect(split('First sentence. And a trailing fragment')).toEqual(['First sentence.', 'And a trailing fragment']);
  });
});

describe('splitParagraphs', () => {
  it('splits on blank lines and joins wrapped lines', () => {
    expect(splitParagraphs('Line one\ncontinues here.\n\nSecond para.\n\n\n  Third.  ')).toEqual([
      'Line one continues here.',
      'Second para.',
      'Third.',
    ]);
  });

  it('treats each line as a paragraph when there are no blank lines', () => {
    expect(splitParagraphs('First.\nSecond.\r\nThird.')).toEqual(['First.', 'Second.', 'Third.']);
  });

  it('returns nothing for blank input', () => {
    expect(splitParagraphs('  \n \n ')).toEqual([]);
  });
});

describe('splitLong', () => {
  it('leaves short sentences alone', () => {
    expect(splitLong('Short sentence.')).toEqual(['Short sentence.']);
  });

  it('splits long sentences at semicolons or commas, each chunk within the limit', () => {
    const clause = 'the committee reviewed the evidence carefully and at great length';
    const long = `${clause}, ${clause}; ${clause}, ${clause}, ${clause}.`;
    expect(long.length).toBeGreaterThan(250);
    const parts = splitLong(long, 250);
    expect(parts.length).toBeGreaterThan(1);
    parts.forEach((p) => expect(p.length).toBeLessThanOrEqual(250));
    expect(parts.join(' ')).toBe(long);
    expect(parts[0].endsWith(';') || parts[0].endsWith(',')).toBe(true);
  });

  it('falls back to spaces when there is no punctuation', () => {
    const long = Array.from({ length: 80 }, (_, i) => `word${i}`).join(' ');
    const parts = splitLong(long, 100);
    parts.forEach((p) => expect(p.length).toBeLessThanOrEqual(100));
    expect(parts.join(' ')).toBe(long);
  });
});

describe('segmentText', () => {
  it('produces a flat list with paragraph indexes and paragraph starts', () => {
    const doc = segmentText('Title\n\nFirst sentence. Second sentence.\n\nThird one.');
    expect(doc.segments.map((s) => s.text)).toEqual(['Title', 'First sentence.', 'Second sentence.', 'Third one.']);
    expect(doc.segments.map((s) => s.paragraph)).toEqual([0, 1, 1, 2]);
    expect(doc.paragraphStarts).toEqual([0, 1, 3]);
    expect(doc.segments.map((s) => s.index)).toEqual([0, 1, 2, 3]);
  });

  it('drops segments with no words (e.g. "***")', () => {
    const doc = segmentText('Hello there.\n\n***\n\nBye.');
    expect(doc.segments.map((s) => s.text)).toEqual(['Hello there.', 'Bye.']);
    expect(doc.paragraphStarts).toEqual([0, 1]);
  });

  it('chunks very long sentences', () => {
    const sentence = `${'This clause goes on, '.repeat(20)}and finally ends.`;
    const doc = segmentText(sentence);
    expect(doc.segments.length).toBeGreaterThan(1);
    doc.segments.forEach((s) => expect(s.text.length).toBeLessThanOrEqual(250));
  });
});

describe('word counts and durations', () => {
  it('counts words', () => {
    expect(countWords("It's a well-known fact — 42 times.")).toBe(6);
    expect(countWords('')).toBe(0);
  });

  it('estimates listening time at 170 wpm scaled by speed', () => {
    expect(estimateMinutes(170, 1)).toBe(1);
    expect(estimateMinutes(340, 2)).toBe(1);
    expect(formatDuration(0.5)).toBe('under 1 min');
    expect(formatDuration(17.6)).toBe('18 min');
    expect(formatDuration(75)).toBe('1 h 15 min');
  });
});
