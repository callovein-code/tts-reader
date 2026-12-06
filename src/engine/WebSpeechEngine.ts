import type { SpeakRequest, SpeechEngine, SpeechEvents, VoiceInfo } from './SpeechEngine';

/**
 * SpeechEngine backed by the browser's Web Speech API.
 *
 * - Pitch is always 1.0; speed only ever goes through `utterance.rate`.
 * - Pause is implemented as "cancel and remember", resume re-speaks from the
 *   last word boundary (or the chunk start), which sidesteps Chrome's broken
 *   pause/resume and Android's pause-is-cancel behaviour.
 * - Rate/voice changes cancel and restart from the current word.
 * - Every utterance gets a generation number; events from cancelled
 *   utterances are ignored, so cancel→onend races can't skip sentences.
 * - A 1 s watchdog covers engines that drop `onend`, and keeps Chrome's
 *   network voices alive past their ~15 s cut-off.
 */

export interface WebSpeechEnv {
  synth: SpeechSynthesis | null;
  Utterance: typeof SpeechSynthesisUtterance | null;
  userAgent: string;
  isHidden: () => boolean;
}

interface CurrentChunk {
  text: string;
  events: SpeechEvents;
  /** Where the currently playing utterance starts within `text`. */
  offset: number;
  /** Start of the last word reported by onboundary (absolute in `text`). */
  wordStart: number;
  started: boolean;
  /** Keep a reference: Chrome can garbage-collect utterances and drop their events. */
  utterance: SpeechSynthesisUtterance | null;
}

const WORD_AT = /^[\p{L}\p{N}][\p{L}\p{N}'’\-]*/u;

export function wordLengthAt(text: string, index: number): number {
  const rest = text.slice(index);
  const m = rest.match(WORD_AT) ?? rest.match(/^\S+/);
  return m ? m[0].length : 0;
}

function toInfo(v: SpeechSynthesisVoice): VoiceInfo {
  return {
    id: v.voiceURI || v.name,
    name: v.name,
    lang: (v.lang || '').replace(/_/g, '-'),
    isDefault: !!v.default,
    local: v.localService !== false,
  };
}

export class WebSpeechEngine implements SpeechEngine {
  readonly name = 'Browser voices';

  private synth: SpeechSynthesis | null;
  private Utterance: typeof SpeechSynthesisUtterance | null;
  private userAgent: string;
  private isHidden: () => boolean;

  private gen = 0;
  private current: CurrentChunk | null = null;
  private paused = false;
  private rate = 1;
  private voiceId: string | null = null;
  private voices: SpeechSynthesisVoice[] = [];
  private lastCancelAt = -Infinity;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(env: Partial<WebSpeechEnv> = {}) {
    this.synth = env.synth !== undefined ? env.synth : typeof speechSynthesis !== 'undefined' ? speechSynthesis : null;
    this.Utterance =
      env.Utterance !== undefined
        ? env.Utterance
        : typeof SpeechSynthesisUtterance !== 'undefined'
          ? SpeechSynthesisUtterance
          : null;
    this.userAgent = env.userAgent ?? (typeof navigator !== 'undefined' ? navigator.userAgent : '');
    this.isHidden =
      env.isHidden ?? (() => typeof document !== 'undefined' && document.visibilityState === 'hidden');
  }

  get supported(): boolean {
    return !!this.synth && !!this.Utterance;
  }

  get isActive(): boolean {
    return !!this.synth && (this.synth.speaking || this.synth.pending);
  }

  speak(request: SpeakRequest, events: SpeechEvents): void {
    if (!this.supported) {
      events.onError?.('unsupported');
      return;
    }
    this.rate = request.rate;
    if (request.voiceId !== undefined) this.voiceId = request.voiceId || null;
    this.paused = false;
    this.current = { text: request.text, events, offset: 0, wordStart: 0, started: false, utterance: null };
    this.startAt(0);
  }

  pause(): void {
    if (!this.current || this.paused) return;
    this.paused = true;
    this.gen++;
    this.stopTimer();
    this.cancelSynth();
  }

  resume(): void {
    if (!this.current || !this.paused) return;
    this.paused = false;
    this.startAt(this.resumePoint());
  }

  stop(): void {
    this.gen++;
    this.stopTimer();
    this.current = null;
    this.paused = false;
    this.cancelSynth();
  }

  setRate(rate: number): void {
    this.rate = rate;
    if (this.current && !this.paused) this.startAt(this.resumePoint());
  }

  setVoice(voiceId: string | null): void {
    this.voiceId = voiceId || null;
    if (this.current && !this.paused) this.startAt(this.resumePoint());
  }

  listVoices(): Promise<VoiceInfo[]> {
    const synth = this.synth;
    if (!synth) return Promise.resolve([]);
    const now = this.refreshVoices();
    if (now.length) return Promise.resolve(now);
    // Voices load asynchronously (Chrome fires voiceschanged; Safari sometimes doesn't fire it at all).
    return new Promise((resolve) => {
      let done = false;
      const started = Date.now();
      const finish = () => {
        if (done) return;
        done = true;
        off();
        clearInterval(poll);
        resolve(this.refreshVoices());
      };
      const off = this.onVoicesChanged((v) => {
        if (v.length) finish();
      });
      const poll = setInterval(() => {
        if (synth.getVoices().length || Date.now() - started > 3000) finish();
      }, 250);
    });
  }

  onVoicesChanged(callback: (voices: VoiceInfo[]) => void): () => void {
    const synth = this.synth;
    if (!synth) return () => {};
    const handler = () => callback(this.refreshVoices());
    if (typeof synth.addEventListener === 'function') {
      synth.addEventListener('voiceschanged', handler);
      return () => synth.removeEventListener('voiceschanged', handler);
    }
    const s = synth as SpeechSynthesis;
    const previous = s.onvoiceschanged;
    s.onvoiceschanged = function (this: SpeechSynthesis, ev: Event) {
      previous?.call(this, ev);
      handler();
    };
    return () => {
      s.onvoiceschanged = previous;
    };
  }

  // ---------------------------------------------------------------------------

  private refreshVoices(): VoiceInfo[] {
    this.voices = this.synth ? this.synth.getVoices() : [];
    return this.voices.map(toInfo);
  }

  private findVoice(id: string | null): SpeechSynthesisVoice | null {
    if (!id || !this.synth) return null;
    if (!this.voices.length) this.voices = this.synth.getVoices();
    return this.voices.find((v) => (v.voiceURI || v.name) === id) ?? null;
  }

  private resumePoint(): number {
    const cur = this.current;
    if (!cur) return 0;
    return cur.started ? cur.wordStart : cur.offset;
  }

  private cancelSynth(): void {
    const synth = this.synth;
    if (!synth) return;
    if (synth.speaking || synth.pending || synth.paused) {
      synth.cancel();
      this.lastCancelAt = Date.now();
    }
  }

  private startAt(offset: number): void {
    const synth = this.synth;
    const Utterance = this.Utterance;
    const cur = this.current;
    if (!synth || !Utterance || !cur) return;

    const gen = ++this.gen;
    this.stopTimer();
    this.cancelSynth();

    while (offset < cur.text.length && /\s/.test(cur.text[offset])) offset++;
    const slice = cur.text.slice(offset);
    if (!/[\p{L}\p{N}]/u.test(slice)) {
      // Nothing left to say in this chunk.
      setTimeout(() => {
        if (gen === this.gen) this.finish();
      }, 0);
      return;
    }

    cur.offset = offset;
    cur.wordStart = offset;
    cur.started = false;

    const u = new Utterance(slice);
    u.rate = this.rate;
    u.pitch = 1; // Never change pitch: speed is rate-only.
    u.volume = 1;
    const voice = this.findVoice(this.voiceId);
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    }

    u.onstart = () => {
      if (gen !== this.gen) return;
      cur.started = true;
      cur.events.onStart?.();
    };
    u.onboundary = (e: SpeechSynthesisEvent) => {
      if (gen !== this.gen) return;
      if (e.name && e.name !== 'word') return;
      cur.started = true;
      const abs = offset + e.charIndex;
      if (abs < offset || abs >= cur.text.length) return;
      cur.wordStart = abs;
      const len = e.charLength > 0 ? e.charLength : wordLengthAt(cur.text, abs);
      cur.events.onBoundary?.(abs, len);
    };
    u.onend = () => {
      if (gen === this.gen) this.finish();
    };
    u.onerror = (e: SpeechSynthesisErrorEvent) => {
      // Our own cancels bump `gen` first, so a matching error here is real
      // (including "interrupted" caused by the OS or another app).
      if (gen !== this.gen) return;
      this.fail(e.error || 'synthesis-failed');
    };
    cur.utterance = u;

    const go = () => {
      if (gen !== this.gen) return;
      if (synth.paused) synth.resume();
      synth.speak(u);
      this.startTimer(gen, voice);
    };
    // Chrome sometimes drops an utterance spoken immediately after cancel().
    if (Date.now() - this.lastCancelAt < 100) setTimeout(go, 60);
    else go();
  }

  private finish(): void {
    const cur = this.current;
    this.gen++;
    this.stopTimer();
    this.current = null;
    cur?.events.onEnd?.();
  }

  private fail(error: string): void {
    const cur = this.current;
    this.gen++;
    this.stopTimer();
    this.current = null;
    this.paused = false;
    cur?.events.onError?.(error);
  }

  private startTimer(gen: number, voice: SpeechSynthesisVoice | null): void {
    const synth = this.synth;
    if (!synth) return;
    // Chrome desktop cuts network ("Google …") voices off after ~15 s; a periodic
    // pause/resume keeps them going. Not on Android, where pause() cancels.
    const keepAlive = !!voice && voice.localService === false && !/Android/i.test(this.userAgent);
    let ticks = 0;
    let idle = 0;
    this.stopTimer();
    this.timer = setInterval(() => {
      const cur = this.current;
      if (gen !== this.gen || !cur) {
        this.stopTimer();
        return;
      }
      ticks++;
      if (this.isHidden()) return;
      const busy = synth.speaking || synth.pending;
      idle = busy ? 0 : idle + 1;
      if (synth.speaking) cur.started = true; // some engines skip onstart
      if (cur.started && idle >= 2) {
        // The engine finished but never fired onend.
        this.finish();
        return;
      }
      if (!cur.started && idle >= 6) {
        this.fail('not-started');
        return;
      }
      if (keepAlive && ticks % 10 === 0 && synth.speaking) {
        synth.pause();
        synth.resume();
      }
    }, 1000);
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
