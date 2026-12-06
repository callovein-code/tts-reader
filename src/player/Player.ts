import { clampRate, type SpeechEngine } from '../engine/SpeechEngine';
import type { Segment, SegmentedText } from '../text/segment';

/**
 * The playback queue: one segment (sentence) per utterance, advancing in
 * onEnd. Owns the reading position; the engine only ever speaks one chunk.
 */

export type PlayerState = 'idle' | 'playing' | 'paused';

export interface PlayerEventMap {
  state: PlayerState;
  position: number;
  word: { index: number; charIndex: number; charLength: number };
  rate: number;
  finished: void;
  error: string;
}

type Listener<T> = (payload: T) => void;

export class Player {
  private segments: Segment[] = [];
  private paragraphStarts: number[] = [];
  private _index = 0;
  private _state: PlayerState = 'idle';
  private _rate = 1;
  private _voiceId: string | null = null;
  private _finished = false;
  /** Index of the segment the engine is holding (paused mid-chunk), or -1. */
  private held = -1;
  private listeners: { [K in keyof PlayerEventMap]?: Set<Listener<PlayerEventMap[K]>> } = {};

  constructor(private engine: SpeechEngine) {}

  get index(): number {
    return this._index;
  }
  get state(): PlayerState {
    return this._state;
  }
  get rate(): number {
    return this._rate;
  }
  get voiceId(): string | null {
    return this._voiceId;
  }
  get length(): number {
    return this.segments.length;
  }
  /** True once the last segment finished playing (cleared by any seek). */
  get finished(): boolean {
    return this._finished;
  }
  get currentSegment(): Segment | undefined {
    return this.segments[this._index];
  }

  on<K extends keyof PlayerEventMap>(event: K, listener: Listener<PlayerEventMap[K]>): () => void {
    const map = this.listeners as Record<string, Set<Listener<PlayerEventMap[K]>> | undefined>;
    const set = (map[event] ??= new Set<Listener<PlayerEventMap[K]>>());
    set.add(listener);
    return () => set.delete(listener);
  }

  private emit<K extends keyof PlayerEventMap>(event: K, payload: PlayerEventMap[K]): void {
    const set = this.listeners[event] as Set<Listener<PlayerEventMap[K]>> | undefined;
    set?.forEach((l) => l(payload));
  }

  private setState(state: PlayerState): void {
    if (state === this._state) return;
    this._state = state;
    this.emit('state', state);
  }

  /** Load a new document. Stops playback. */
  load(doc: SegmentedText, startIndex = 0): void {
    this.engine.stop();
    this.held = -1;
    this.segments = doc.segments;
    this.paragraphStarts = doc.paragraphStarts;
    this._finished = false;
    this._index = this.clampIndex(startIndex);
    this.setState('idle');
    this.emit('position', this._index);
  }

  /** Unload everything (e.g. the open article was deleted). */
  clear(): void {
    this.load({ segments: [], paragraphStarts: [] }, 0);
  }

  play(): void {
    if (!this.segments.length || this._state === 'playing') return;
    if (this._finished) {
      this._finished = false;
      this._index = 0;
      this.held = -1;
      this.emit('position', 0);
    }
    this.setState('playing');
    if (this.held === this._index) this.engine.resume();
    else this.speakCurrent();
  }

  pause(): void {
    if (this._state !== 'playing') return;
    this.engine.pause();
    this.setState('paused');
  }

  toggle(): void {
    if (this._state === 'playing') this.pause();
    else this.play();
  }

  /** Stop speaking. The position is kept, so play() restarts the current sentence. */
  stop(): void {
    this.engine.stop();
    this.held = -1;
    this.setState('idle');
  }

  /** Jump to a segment. Keeps playing if playing; otherwise just moves the position. */
  seek(index: number): void {
    if (!this.segments.length) return;
    this._index = this.clampIndex(index);
    this._finished = false;
    if (this._state === 'playing') {
      this.speakCurrent();
    } else {
      this.engine.stop();
      this.held = -1;
    }
    this.emit('position', this._index);
  }

  next(): void {
    if (this._index < this.segments.length - 1) this.seek(this._index + 1);
  }

  prev(): void {
    this.seek(Math.max(0, this._index - 1));
  }

  nextParagraph(): void {
    const seg = this.segments[this._index];
    if (!seg) return;
    const target = this.paragraphStarts[seg.paragraph + 1];
    if (target !== undefined) this.seek(target);
  }

  /** Go to the start of this paragraph, or the previous one if already at the start. */
  prevParagraph(): void {
    const seg = this.segments[this._index];
    if (!seg) return;
    const start = this.paragraphStarts[seg.paragraph];
    if (this._index > start) this.seek(start);
    else if (seg.paragraph > 0) this.seek(this.paragraphStarts[seg.paragraph - 1]);
    else this.seek(0);
  }

  /** Change speed. Applies immediately: the engine restarts the current sentence/word at the new rate. */
  setRate(rate: number): void {
    const r = clampRate(rate);
    if (r === this._rate) return;
    this._rate = r;
    this.engine.setRate(r);
    this.emit('rate', r);
  }

  setVoice(voiceId: string | null): void {
    this._voiceId = voiceId || null;
    this.engine.setVoice(this._voiceId);
  }

  private clampIndex(i: number): number {
    if (!this.segments.length) return 0;
    if (!isFinite(i)) return 0;
    return Math.min(this.segments.length - 1, Math.max(0, Math.round(i)));
  }

  private speakCurrent(): void {
    const index = this._index;
    const seg = this.segments[index];
    if (!seg) return;
    this.held = index;
    this.engine.speak(
      { text: seg.text, rate: this._rate, voiceId: this._voiceId },
      {
        onBoundary: (charIndex, charLength) => this.emit('word', { index, charIndex, charLength }),
        onEnd: () => this.advance(index),
        onError: (error) => {
          this.held = -1;
          if (this._state === 'playing') this.setState('paused');
          this.emit('error', error);
        },
      },
    );
  }

  private advance(from: number): void {
    if (this._state !== 'playing' || from !== this._index) return;
    if (this._index >= this.segments.length - 1) {
      this.held = -1;
      this._finished = true;
      this.setState('idle');
      this.emit('finished', undefined);
      return;
    }
    this._index++;
    this.emit('position', this._index);
    this.speakCurrent();
  }
}
