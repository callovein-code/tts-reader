/**
 * Platform integrations: Media Session (lock-screen / headphone buttons)
 * and Screen Wake Lock.
 */

export const isIOS =
  typeof navigator !== 'undefined' &&
  (/iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));

export interface MediaHandlers {
  play(): void;
  pause(): void;
  stop(): void;
  previous(): void;
  next(): void;
}

/**
 * Most browsers only route media keys / lock-screen controls to a page that is
 * playing media, and speech synthesis doesn't count. A looping silent audio
 * track (generated in memory, no network) makes the page a media session
 * while reading. Skipped on iOS, where it can interfere with speech audio.
 */
function createSilentAudio(): HTMLAudioElement | null {
  if (typeof Audio === 'undefined' || isIOS) return null;
  const sampleRate = 3000;
  const seconds = 6; // Chrome ignores media shorter than ~5 s for its media controls.
  const samples = sampleRate * seconds;
  const buffer = new ArrayBuffer(44 + samples);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => [...s].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate, true); // byte rate
  view.setUint16(32, 1, true); // block align
  view.setUint16(34, 8, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, samples, true);
  new Uint8Array(buffer, 44).fill(128); // 8-bit silence
  const audio = new Audio(URL.createObjectURL(new Blob([buffer], { type: 'audio/wav' })));
  audio.loop = true;
  audio.preload = 'auto';
  return audio;
}

export class MediaControls {
  private audio: HTMLAudioElement | null = null;
  private readonly supported = typeof navigator !== 'undefined' && 'mediaSession' in navigator;

  constructor(handlers: MediaHandlers) {
    if (!this.supported) return;
    const ms = navigator.mediaSession;
    const set = (action: MediaSessionAction, fn: () => void) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        /* action not supported */
      }
    };
    set('play', handlers.play);
    set('pause', handlers.pause);
    set('stop', handlers.stop);
    set('previoustrack', handlers.previous);
    set('nexttrack', handlers.next);
    set('seekbackward', handlers.previous);
    set('seekforward', handlers.next);
    this.audio = createSilentAudio();
  }

  setMetadata(title: string, subtitle = 'TTS Reader'): void {
    if (!this.supported || typeof MediaMetadata === 'undefined') return;
    const base = new URL('./', location.href).href;
    navigator.mediaSession.metadata = new MediaMetadata({
      title,
      artist: subtitle,
      album: 'TTS Reader',
      artwork: [
        { src: `${base}icons/icon-192.png`, sizes: '192x192', type: 'image/png' },
        { src: `${base}icons/icon-512.png`, sizes: '512x512', type: 'image/png' },
      ],
    });
  }

  /** Call synchronously inside the user gesture that starts playback. */
  setPlaying(playing: boolean): void {
    if (!this.supported) return;
    navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    if (!this.audio) return;
    if (playing) this.audio.play().catch(() => undefined);
    else this.audio.pause();
  }

  clear(): void {
    if (!this.supported) return;
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = 'none';
    this.audio?.pause();
  }
}

export class ScreenWakeLock {
  private sentinel: WakeLockSentinel | null = null;
  private wanted = false;
  readonly supported = typeof navigator !== 'undefined' && 'wakeLock' in navigator;

  constructor() {
    if (typeof document === 'undefined') return;
    // The lock is released automatically when the page is hidden; take it back on return.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.wanted) void this.acquire();
    });
  }

  async enable(): Promise<void> {
    this.wanted = true;
    await this.acquire();
  }

  async disable(): Promise<void> {
    this.wanted = false;
    const s = this.sentinel;
    this.sentinel = null;
    try {
      await s?.release();
    } catch {
      /* already released */
    }
  }

  private async acquire(): Promise<void> {
    if (!this.supported || this.sentinel || document.visibilityState !== 'visible') return;
    try {
      this.sentinel = await navigator.wakeLock.request('screen');
      this.sentinel.addEventListener('release', () => {
        this.sentinel = null;
      });
    } catch {
      /* denied (battery saver, unsupported context) */
    }
  }
}
