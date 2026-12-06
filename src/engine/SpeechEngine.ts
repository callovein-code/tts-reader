/**
 * The speech back-end abstraction. The player only talks to this interface,
 * so a cloud or local engine (OpenAI TTS, ElevenLabs, Kokoro, …) can be
 * added later. Such an engine would also implement `exportAudio`, which
 * enables the "Download audio" button.
 *
 * An engine speaks one chunk (sentence) at a time; the player owns the
 * queue of chunks and asks for the next one when `onEnd` fires.
 */

export interface VoiceInfo {
  /** Stable identifier used to remember the choice (voiceURI for Web Speech). */
  id: string;
  name: string;
  /** BCP 47 language tag, e.g. "en-GB". */
  lang: string;
  /** The platform's default voice. */
  isDefault: boolean;
  /** Runs on-device (false for network voices). */
  local: boolean;
}

export interface SpeakRequest {
  text: string;
  /** Playback speed multiplier. Pitch is never changed by an engine. */
  rate: number;
  /** Voice id from listVoices(); null/empty means the platform default. */
  voiceId?: string | null;
}

export interface SpeechEvents {
  onStart?(): void;
  /** The chunk finished naturally (not stopped, paused or restarted). */
  onEnd?(): void;
  /** A word boundary, as character offset/length into the text given to speak(). */
  onBoundary?(charIndex: number, charLength: number): void;
  onError?(error: string): void;
}

export interface ExportOptions {
  rate: number;
  voiceId?: string | null;
}

export interface SpeechEngine {
  readonly name: string;
  /** Whether this engine can run in the current environment. */
  readonly supported: boolean;
  /** True while audio is being produced or queued. */
  readonly isActive: boolean;

  /** Speak one chunk, replacing anything currently being spoken. */
  speak(request: SpeakRequest, events: SpeechEvents): void;
  /** Pause the current chunk; resume() continues it. */
  pause(): void;
  resume(): void;
  /** Stop and forget the current chunk. */
  stop(): void;
  /** Change speed; takes effect immediately if something is being spoken. */
  setRate(rate: number): void;
  /** Change voice; takes effect immediately if something is being spoken. */
  setVoice(voiceId: string | null): void;

  listVoices(): Promise<VoiceInfo[]>;
  /** Subscribe to voice-list changes. Returns an unsubscribe function. */
  onVoicesChanged(callback: (voices: VoiceInfo[]) => void): () => void;

  /** Render text to an audio file. Only engines that can produce audio data implement this. */
  exportAudio?(text: string, options: ExportOptions): Promise<Blob>;
}

export const MIN_RATE = 0.5;
export const MAX_RATE = 3;

export function clampRate(rate: number): number {
  if (!isFinite(rate)) return 1;
  // Two decimals so presets like 0.75× survive; the slider itself moves in 0.1 steps.
  return Math.round(Math.min(MAX_RATE, Math.max(MIN_RATE, rate)) * 100) / 100;
}
