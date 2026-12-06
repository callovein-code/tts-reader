import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSpeechEngine } from '../src/engine/WebSpeechEngine';
import { Player } from '../src/player/Player';
import { segmentText } from '../src/text/segment';

/** A fake speechSynthesis that speaks instantly and lets tests finish utterances on demand. */
class MockUtterance {
  rate = 1;
  pitch = 1;
  volume = 1;
  voice: unknown = null;
  lang = '';
  onstart: ((e: unknown) => void) | null = null;
  onend: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  onboundary: ((e: unknown) => void) | null = null;
  constructor(public text: string) {}
}

class MockSynth {
  speaking = false;
  pending = false;
  paused = false;
  current: MockUtterance | null = null;
  spoken: MockUtterance[] = [];
  /** What a cancelled utterance fires: Chrome fires an "interrupted" error, Safari fires onend. */
  cancelFires: 'error' | 'end' = 'error';
  voices = [
    { voiceURI: 'v-en', name: 'English Voice', lang: 'en-US', default: true, localService: true },
    { voiceURI: 'v-fr', name: 'French Voice', lang: 'fr-FR', default: false, localService: true },
  ];

  speak(u: MockUtterance) {
    this.spoken.push(u);
    this.current = u;
    this.speaking = true;
    u.onstart?.({});
  }
  cancel() {
    const u = this.current;
    this.current = null;
    this.speaking = false;
    if (!u) return;
    if (this.cancelFires === 'end') u.onend?.({});
    else u.onerror?.({ error: 'interrupted' });
  }
  pause() {
    this.paused = true;
  }
  resume() {
    this.paused = false;
  }
  getVoices() {
    return this.voices;
  }
  addEventListener() {}
  removeEventListener() {}

  /** Test helpers */
  finish() {
    const u = this.current;
    this.current = null;
    this.speaking = false;
    u?.onend?.({});
  }
  boundary(charIndex: number, charLength: number) {
    this.current?.onboundary?.({ name: 'word', charIndex, charLength });
  }
  get last(): MockUtterance {
    return this.spoken[this.spoken.length - 1];
  }
}

const TEXT = 'First sentence here. Second sentence here.\n\nThird sentence in a new paragraph. Fourth sentence ends it.';

function setup(cancelFires: 'error' | 'end' = 'error') {
  const synth = new MockSynth();
  synth.cancelFires = cancelFires;
  const engine = new WebSpeechEngine({
    synth: synth as unknown as SpeechSynthesis,
    Utterance: MockUtterance as unknown as typeof SpeechSynthesisUtterance,
    userAgent: 'test',
    isHidden: () => false,
  });
  const player = new Player(engine);
  const doc = segmentText(TEXT);
  player.load(doc);
  const positions: number[] = [];
  player.on('position', (i) => positions.push(i));
  return { synth, engine, player, doc, positions };
}

/** Let the engine's post-cancel delay elapse. */
const flush = () => vi.advanceTimersByTime(100);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe.each(['error', 'end'] as const)('Player + WebSpeechEngine (cancel fires %s)', (cancelFires) => {
  it('speaks one sentence per utterance and advances in onend', () => {
    const { synth, player, doc } = setup(cancelFires);
    expect(doc.segments).toHaveLength(4);
    player.play();
    expect(player.state).toBe('playing');
    expect(synth.last.text).toBe('First sentence here.');
    synth.finish();
    expect(player.index).toBe(1);
    expect(synth.last.text).toBe('Second sentence here.');
    synth.finish();
    synth.finish();
    synth.finish();
    expect(player.state).toBe('idle');
    expect(player.finished).toBe(true);
    expect(synth.spoken).toHaveLength(4);
  });

  it('always uses pitch 1 and puts speed in rate', () => {
    const { synth, player } = setup(cancelFires);
    player.setRate(1.75);
    player.play();
    expect(synth.last.pitch).toBe(1);
    expect(synth.last.rate).toBe(1.75);
  });

  it('changes rate mid-sentence by cancelling and restarting from the current word', () => {
    const { synth, player } = setup(cancelFires);
    player.play();
    synth.boundary(6, 8); // "sentence"
    player.setRate(2);
    flush();
    expect(synth.last.text).toBe('sentence here.');
    expect(synth.last.rate).toBe(2);
    expect(synth.last.pitch).toBe(1);
    expect(player.index).toBe(0);
    // The cancelled utterance's events must not advance the queue twice.
    synth.finish();
    expect(player.index).toBe(1);
    expect(synth.last.text).toBe('Second sentence here.');
    expect(synth.last.rate).toBe(2);
  });

  it('restarts the whole sentence on rate change when no word boundaries were reported', () => {
    const { synth, player } = setup(cancelFires);
    player.play();
    player.setRate(0.75);
    flush();
    expect(synth.last.text).toBe('First sentence here.');
    expect(synth.last.rate).toBe(0.75);
  });

  it('reports word boundaries relative to the full sentence after a restart', () => {
    const { synth, player } = setup(cancelFires);
    const words: number[] = [];
    player.on('word', (w) => words.push(w.charIndex));
    player.play();
    synth.boundary(6, 8);
    player.setRate(1.5);
    flush();
    synth.boundary(9, 4); // "here." within "sentence here."
    expect(words).toEqual([6, 15]);
  });

  it('pauses by cancelling, and resumes the same sentence from the last word', () => {
    const { synth, player } = setup(cancelFires);
    player.play();
    synth.finish(); // now on sentence 1
    synth.boundary(7, 8);
    player.pause();
    expect(player.state).toBe('paused');
    expect(synth.speaking).toBe(false);
    expect(player.index).toBe(1);
    const before = synth.spoken.length;
    player.play();
    flush();
    expect(synth.spoken.length).toBe(before + 1);
    expect(synth.last.text).toBe('sentence here.');
    expect(player.index).toBe(1);
  });

  it('skips forward and back while playing without double-advancing', () => {
    const { synth, player, positions } = setup(cancelFires);
    player.play();
    player.next();
    flush();
    expect(player.index).toBe(1);
    expect(synth.last.text).toBe('Second sentence here.');
    player.prev();
    flush();
    expect(player.index).toBe(0);
    expect(synth.last.text).toBe('First sentence here.');
    synth.finish();
    expect(player.index).toBe(1);
    expect(positions).toEqual([1, 0, 1]);
  });

  it('moves the position without speaking when paused, then plays from there', () => {
    const { synth, player } = setup(cancelFires);
    player.play();
    player.pause();
    const count = synth.spoken.length;
    player.seek(3);
    expect(synth.spoken.length).toBe(count);
    expect(player.state).toBe('paused');
    player.play();
    flush();
    expect(synth.last.text).toBe('Fourth sentence ends it.');
  });

  it('navigates by paragraph', () => {
    const { player } = setup(cancelFires);
    player.nextParagraph();
    expect(player.index).toBe(2);
    player.next();
    expect(player.index).toBe(3);
    player.prevParagraph(); // to the start of this paragraph
    expect(player.index).toBe(2);
    player.prevParagraph(); // then to the previous paragraph
    expect(player.index).toBe(0);
  });

  it('stop keeps the position and restarts that sentence on play', () => {
    const { synth, player } = setup(cancelFires);
    player.play();
    synth.finish();
    synth.boundary(7, 8);
    player.stop();
    expect(player.state).toBe('idle');
    expect(player.index).toBe(1);
    player.play();
    flush();
    expect(synth.last.text).toBe('Second sentence here.');
  });

  it('starts at a saved position', () => {
    const { synth, player, doc } = setup(cancelFires);
    player.load(doc, 2);
    player.play();
    expect(synth.last.text).toBe('Third sentence in a new paragraph.');
  });

  it('applies a new voice immediately', () => {
    const { synth, player } = setup(cancelFires);
    player.play();
    player.setVoice('v-fr');
    flush();
    expect((synth.last.voice as { voiceURI: string }).voiceURI).toBe('v-fr');
    expect(synth.last.lang).toBe('fr-FR');
  });
});

describe('WebSpeechEngine watchdog and errors', () => {
  it('advances if the engine stops without firing onend', () => {
    const { synth, player } = setup();
    player.play();
    // Engine goes quiet but never fires onend.
    synth.speaking = false;
    synth.current = null;
    vi.advanceTimersByTime(2500);
    expect(player.index).toBe(1);
    expect(synth.last.text).toBe('Second sentence here.');
  });

  it('pauses and reports a real error', () => {
    const { synth, player } = setup();
    const errors: string[] = [];
    player.on('error', (e) => errors.push(e));
    player.play();
    synth.current?.onerror?.({ error: 'synthesis-failed' });
    expect(player.state).toBe('paused');
    expect(errors).toEqual(['synthesis-failed']);
    // Resuming re-speaks the same sentence.
    const count = synth.spoken.length;
    player.play();
    flush();
    expect(synth.spoken.length).toBe(count + 1);
    expect(synth.last.text).toBe('First sentence here.');
  });

  it('lists voices', async () => {
    const { engine } = setup();
    const voices = await engine.listVoices();
    expect(voices.map((v) => v.id)).toEqual(['v-en', 'v-fr']);
    expect(voices[0].isDefault).toBe(true);
  });

  it('reports unsupported environments', () => {
    const engine = new WebSpeechEngine({ synth: null, Utterance: null, userAgent: '', isHidden: () => false });
    expect(engine.supported).toBe(false);
    const player = new Player(engine);
    const errors: string[] = [];
    player.on('error', (e) => errors.push(e));
    player.load(segmentText('Hello.'));
    player.play();
    expect(errors).toEqual(['unsupported']);
    expect(player.state).toBe('paused');
  });
});
