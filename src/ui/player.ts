import type { VoiceInfo } from '../engine/SpeechEngine';
import type { Player, PlayerState } from '../player/Player';
import { estimateMinutes, formatDuration } from '../text/segment';
import { $, formatRate, setIcon } from './common';

export interface PlayerBarHandlers {
  /** Called when the user picks a speed (slider release, chip, keyboard). */
  onRate(rate: number): void;
  onVoice(voiceId: string | null): void;
  onDownload(): void;
}

/** The bottom player bar: transport buttons, progress/seek, speed and voice. */
export class PlayerBar {
  readonly root = $('#player');
  private playBtn = $<HTMLButtonElement>('#btn-play');
  private progress = $<HTMLInputElement>('#progress');
  private posLabel = $('#pos-label');
  private timeLabel = $('#time-label');
  private speedRange = $<HTMLInputElement>('#speed');
  private speedOut = $('#speed-out');
  private speedLabel = $('#speed-label');
  private speedHint = $('#speed-hint');
  private optionsBtn = $<HTMLButtonElement>('#btn-options');
  private options = $('#player-options');
  private voiceLabel = $('#voice-label');
  private downloadBtn = $<HTMLButtonElement>('#btn-download');
  private downloadWrap = $('#download-wrap');
  private chips = Array.from(document.querySelectorAll<HTMLButtonElement>('#player-options .chip'));
  private dragging = false;
  /** wordsBefore[i] = number of words in segments before i; last entry = total. */
  private wordsBefore: number[] = [0];

  constructor(
    private player: Player,
    handlers: PlayerBarHandlers,
  ) {
    $('#btn-prev-para').addEventListener('click', () => player.prevParagraph());
    $('#btn-prev').addEventListener('click', () => player.prev());
    this.playBtn.addEventListener('click', () => player.toggle());
    $('#btn-next').addEventListener('click', () => player.next());
    $('#btn-next-para').addEventListener('click', () => player.nextParagraph());
    $('#btn-stop').addEventListener('click', () => player.stop());

    this.progress.addEventListener('input', () => {
      this.dragging = true;
      this.renderPosition(Number(this.progress.value));
    });
    this.progress.addEventListener('change', () => {
      this.dragging = false;
      player.seek(Number(this.progress.value));
    });

    // Show the value live while dragging; apply on release so speech isn't restarted dozens of times.
    this.speedRange.addEventListener('input', () => this.renderRate(Number(this.speedRange.value), false));
    this.speedRange.addEventListener('change', () => handlers.onRate(Number(this.speedRange.value)));
    this.chips.forEach((chip) => chip.addEventListener('click', () => handlers.onRate(Number(chip.dataset.rate))));

    this.optionsBtn.addEventListener('click', () => this.toggleOptions());
    this.downloadBtn.addEventListener('click', () => handlers.onDownload());

    player.on('state', (s) => this.renderState(s));
    player.on('position', (i) => {
      if (!this.dragging) this.renderPosition(i);
    });
    player.on('rate', (r) => this.renderRate(r));
    player.on('finished', () => this.renderPosition(player.index));
    this.renderState(player.state);
    this.renderRate(player.rate);
  }

  setVisible(visible: boolean): void {
    this.root.hidden = !visible;
  }

  toggleOptions(force?: boolean): void {
    const open = force ?? this.options.hidden;
    this.options.hidden = !open;
    this.optionsBtn.setAttribute('aria-expanded', String(open));
  }

  /** Provide per-segment word counts for the time-left estimate. */
  setWordCounts(counts: number[]): void {
    this.wordsBefore = [0];
    for (const c of counts) this.wordsBefore.push(this.wordsBefore[this.wordsBefore.length - 1] + c);
    this.progress.max = String(Math.max(0, counts.length - 1));
    this.renderPosition(this.player.index);
  }

  setVoiceLabel(label: string): void {
    this.voiceLabel.textContent = label;
  }

  setDownloadAvailable(available: boolean): void {
    this.downloadBtn.disabled = !available;
    this.downloadWrap.title = available ? 'Download audio' : 'Available when a premium voice is added.';
  }

  private renderState(state: PlayerState): void {
    const playing = state === 'playing';
    setIcon(this.playBtn, playing ? 'pause' : 'play');
    this.playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  private renderPosition(index: number): void {
    const total = this.player.length;
    if (!total) {
      this.posLabel.textContent = '—';
      this.timeLabel.textContent = '';
      this.progress.value = '0';
      return;
    }
    const finished = this.player.finished;
    this.progress.value = String(index);
    const pct = finished ? 100 : Math.round((index / total) * 100);
    this.posLabel.textContent = `Sentence ${index + 1} of ${total} · ${pct}%`;
    const totalWords = this.wordsBefore[this.wordsBefore.length - 1] ?? 0;
    const remaining = finished ? 0 : totalWords - (this.wordsBefore[index] ?? 0);
    this.timeLabel.textContent = finished ? 'Finished' : `${formatDuration(estimateMinutes(remaining, this.player.rate))} left`;
    this.progress.style.setProperty('--fill', `${pct}%`);
  }

  private renderRate(rate: number, syncSlider = true): void {
    const label = formatRate(rate);
    if (syncSlider) this.speedRange.value = String(rate);
    this.speedOut.textContent = label;
    this.speedLabel.textContent = label;
    this.speedHint.hidden = rate <= 2;
    this.chips.forEach((chip) => chip.setAttribute('aria-pressed', String(Math.abs(Number(chip.dataset.rate) - rate) < 0.001)));
    if (syncSlider) this.renderPosition(this.player.index);
  }
}

/** Fill a <select> with voices grouped by language, the browser's language first. */
export function fillVoiceSelect(select: HTMLSelectElement, voices: VoiceInfo[], selected: string | null): void {
  const userLang = (typeof navigator !== 'undefined' && navigator.language) || 'en';
  const userPrimary = userLang.split('-')[0].toLowerCase();
  let names: Intl.DisplayNames | null = null;
  try {
    names = new Intl.DisplayNames([userLang, 'en'], { type: 'language' });
  } catch {
    names = null;
  }
  const langName = (code: string) => {
    if (!code) return 'Other';
    try {
      return names?.of(code) ?? code;
    } catch {
      return code;
    }
  };

  const groups = new Map<string, VoiceInfo[]>();
  for (const v of voices) {
    const primary = (v.lang.split('-')[0] || '').toLowerCase();
    if (!groups.has(primary)) groups.set(primary, []);
    groups.get(primary)!.push(v);
  }
  const order = [...groups.keys()].sort((a, b) => {
    if (a === userPrimary) return -1;
    if (b === userPrimary) return 1;
    return langName(a).localeCompare(langName(b));
  });

  const frag = document.createDocumentFragment();
  const def = document.createElement('option');
  def.value = '';
  def.textContent = 'Browser default';
  frag.append(def);

  for (const key of order) {
    const group = document.createElement('optgroup');
    group.label = langName(key);
    const list = groups.get(key)!.sort((a, b) => {
      const exact = Number(b.lang.toLowerCase() === userLang.toLowerCase()) - Number(a.lang.toLowerCase() === userLang.toLowerCase());
      if (exact) return exact;
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      if (a.lang !== b.lang) return a.lang.localeCompare(b.lang);
      return a.name.localeCompare(b.name);
    });
    for (const v of list) {
      const opt = document.createElement('option');
      opt.value = v.id;
      opt.textContent = `${v.name} (${v.lang || '?'})${v.isDefault ? ' · default' : ''}${v.local ? '' : ' · online'}`;
      group.append(opt);
    }
    frag.append(group);
  }
  select.replaceChildren(frag);
  select.value = selected && voices.some((v) => v.id === selected) ? selected : '';
}
