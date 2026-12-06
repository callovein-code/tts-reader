import './styles.css';

import { createArticle } from './article';
import type { SpeechEngine, VoiceInfo } from './engine/SpeechEngine';
import { WebSpeechEngine } from './engine/WebSpeechEngine';
import { fetchArticle, ImportError, normaliseUrl } from './import/fetchArticle';
import { MediaControls, ScreenWakeLock } from './platform/platform';
import { Player } from './player/Player';
import { Library, type Article } from './store/library';
import { kv, SettingsStore, TEXT_SIZE_MAX, TEXT_SIZE_MIN, type Settings } from './store/settings';
import { cleanupText } from './text/cleanup';
import { countWords, estimateMinutes, formatDuration, segmentText, type SegmentedText } from './text/segment';
import { $, confirmDialog, formatNumber, formatRate, openDialog, promptDialog, renderIcons, toast } from './ui/common';
import { LibraryView } from './ui/library';
import { fillVoiceSelect, PlayerBar } from './ui/player';
import { ReaderView } from './ui/reader';
import { SettingsView } from './ui/settings';

// -----------------------------------------------------------------------------
// Core objects
// -----------------------------------------------------------------------------

const settings = new SettingsStore();
const engine: SpeechEngine = new WebSpeechEngine();
const player = new Player(engine);
const library = new Library();
const wakeLock = new ScreenWakeLock();
const media = new MediaControls({
  play: () => player.play(),
  pause: () => player.pause(),
  stop: () => player.stop(),
  previous: () => player.prev(),
  next: () => player.next(),
});

interface OpenArticle {
  article: Article;
  doc: SegmentedText;
}

let articles: Article[] = [];
let current: OpenArticle | null = null;
let voices: VoiceInfo[] = [];
const segLocale = (typeof navigator !== 'undefined' && navigator.language) || 'en';

renderIcons();

// -----------------------------------------------------------------------------
// Views
// -----------------------------------------------------------------------------

const reader = new ReaderView(
  {
    container: $('#reader'),
    body: $('#reader-body'),
    title: $('#reader-title'),
    meta: $('#reader-meta'),
    jump: $<HTMLButtonElement>('#jump-current'),
    header: $('.app-header'),
    player: $('#player'),
  },
  (index) => {
    // Tap a sentence: read from there. (Runs inside the tap, so iOS allows speech.)
    player.seek(index);
    player.play();
  },
);

const bar = new PlayerBar(player, {
  onRate: setRate,
  onVoice: setVoice,
  onDownload: () => void downloadAudio(),
});
bar.setDownloadAvailable(typeof engine.exportAudio === 'function');

const libraryView = new LibraryView({
  open: (a) => {
    if (current?.article.id !== a.id) openArticle(a);
    go('reader');
  },
  rename: (a) => void renameArticle(a),
  toggleFinished: (a) => void toggleFinished(a),
  remove: (a) => void removeArticle(a),
});

new SettingsView(settings, { wakeLockSupported: wakeLock.supported, onRate: setRate });

// -----------------------------------------------------------------------------
// Routing
// -----------------------------------------------------------------------------

type Route = 'add' | 'reader' | 'library' | 'settings';
const ROUTES: Route[] = ['add', 'reader', 'library', 'settings'];

function currentRoute(): Route {
  const h = location.hash.replace(/^#\/?/, '') as Route;
  if (ROUTES.includes(h)) return h;
  return current ? 'reader' : 'add';
}

function route(): void {
  const r = currentRoute();
  document.querySelectorAll<HTMLElement>('.view').forEach((v) => (v.hidden = v.dataset.view !== r));
  document.querySelectorAll<HTMLElement>('.tab').forEach((t) => {
    if (t.dataset.route === r) t.setAttribute('aria-current', 'page');
    else t.removeAttribute('aria-current');
  });
  $('#reader-empty').hidden = !!current;
  if (r === 'library') renderLibrary();
  if (r !== 'reader') window.scrollTo(0, 0);
  reader.setActive(r === 'reader');
  const titles: Record<Route, string> = {
    add: 'TTS Reader',
    reader: current ? `${current.article.title} · TTS Reader` : 'Reader · TTS Reader',
    library: 'Library · TTS Reader',
    settings: 'Settings · TTS Reader',
  };
  document.title = titles[r];
}

function go(r: Route): void {
  if (location.hash !== `#/${r}`) location.hash = `#/${r}`;
  else route();
}

window.addEventListener('hashchange', route);

// -----------------------------------------------------------------------------
// Player wiring
// -----------------------------------------------------------------------------

player.on('position', (i) => {
  reader.setCurrent(i);
  saveProgress();
});

player.on('word', ({ index, charIndex, charLength }) => reader.setWord(index, charIndex, charLength));

player.on('state', (state) => {
  const playing = state === 'playing';
  // Synchronous inside the user's tap, so the silent media-session audio may start.
  media.setPlaying(playing);
  if (playing) {
    hideBanner();
    if (current?.article.finished) current.article.finished = false;
    if (settings.get().keepAwake) void wakeLock.enable();
  } else {
    void wakeLock.disable();
    saveProgress();
  }
});

player.on('finished', () => {
  saveProgress();
  toast('Finished. Press play to start again.');
});

player.on('error', (error) => {
  const messages: Record<string, string> = {
    'not-allowed': 'The browser blocked speech. Tap play to start.',
    'not-started': "The voice didn't start. Tap play to try again, or pick another voice.",
    interrupted: 'Reading was interrupted by another app or sound.',
    'audio-busy': 'Another app is using audio. Tap resume when it’s free.',
    unsupported: "This browser can't read text aloud.",
    'voice-unavailable': 'That voice is unavailable. Pick another voice.',
    'language-unavailable': 'That language is unavailable. Pick another voice.',
  };
  const message = messages[error] ?? `Speech stopped (${error}).`;
  showBanner(message, 'Resume', () => player.play());
});

function setRate(rate: number): void {
  player.setRate(rate);
  settings.update({ rate: player.rate });
  if (current) reader.setMeta(metaFor(current.article));
  updatePasteStats();
}

function setVoice(id: string | null): void {
  player.setVoice(id);
  settings.update({ voiceId: id });
  renderVoiceSelection();
}

// -----------------------------------------------------------------------------
// Articles
// -----------------------------------------------------------------------------

function metaFor(a: Article): string {
  const rate = player.rate;
  const parts = [`${formatNumber(a.wordCount)} words`, `${formatDuration(estimateMinutes(a.wordCount, rate))} at ${formatRate(rate)}`];
  if (a.source?.url) {
    let host = a.source.url;
    try {
      host = new URL(a.source.url).hostname.replace(/^www\./, '');
    } catch {
      /* keep raw */
    }
    parts.push(a.source.via === 'fallback' ? `from ${host} via ${a.source.service ?? 'reader service'}` : `from ${host}`);
  }
  if (!a.cleaned) parts.push('original text');
  return parts.join(' · ');
}

function openArticle(a: Article, opts: { autoplay?: boolean } = {}): boolean {
  const doc = segmentText(a.body, { locale: segLocale });
  const n = doc.segments.length;
  if (!n) {
    toast("There's nothing to read in that text.");
    return false;
  }
  hideBanner();
  let start = a.finished ? 0 : a.position;
  // If the text was re-processed since the position was saved, map by progress.
  if (a.segmentCount && a.segmentCount !== n) start = Math.round(a.progress * n);
  start = Math.min(n - 1, Math.max(0, start || 0));
  a.segmentCount = n;
  a.lastReadAt = Date.now();
  current = { article: a, doc };

  reader.render(a.title, metaFor(a), doc, voiceLang());
  player.load(doc, start);
  bar.setWordCounts(doc.segments.map((s) => countWords(s.text)));
  bar.setVisible(true);
  media.setMetadata(a.title);
  kv.set('last', a.id);
  if (!articles.includes(a)) articles.unshift(a);
  $('#reader-empty').hidden = true;
  if (opts.autoplay) player.play();
  return true;
}

function closeArticle(): void {
  player.clear();
  current = null;
  reader.clear();
  bar.setVisible(false);
  media.clear();
  kv.remove('last');
  $('#reader-empty').hidden = false;
}

function saveProgress(): void {
  if (!current) return;
  const a = current.article;
  const n = current.doc.segments.length;
  a.position = player.index;
  a.segmentCount = n;
  if (player.finished) {
    a.finished = true;
    a.progress = 1;
  } else {
    a.progress = n ? player.index / n : 0;
  }
  a.updatedAt = a.lastReadAt = Date.now();
  // Synchronous backup: IndexedDB writes may not complete during pagehide.
  kv.set('pos', { id: a.id, position: a.position, progress: a.progress, finished: a.finished, t: a.updatedAt });
  persist(a);
}

function persist(a: Article): void {
  library.put(a).catch((err) => console.error('Saving failed', err));
  if (currentRoute() === 'library') renderLibrary();
}

function renderLibrary(): void {
  articles.sort((a, b) => (b.lastReadAt ?? b.createdAt) - (a.lastReadAt ?? a.createdAt));
  libraryView.render(articles, current?.article.id ?? null);
}

async function renameArticle(a: Article): Promise<void> {
  const title = await promptDialog('Rename article', 'Title', a.title);
  if (!title) return;
  a.title = title;
  a.updatedAt = Date.now();
  persist(a);
  if (current?.article === a) {
    reader.setTitle(title);
    media.setMetadata(title);
  }
  renderLibrary();
}

async function toggleFinished(a: Article): Promise<void> {
  a.finished = !a.finished;
  a.progress = a.finished ? 1 : a.segmentCount ? a.position / a.segmentCount : 0;
  a.updatedAt = Date.now();
  persist(a);
  renderLibrary();
}

async function removeArticle(a: Article): Promise<void> {
  const ok = await confirmDialog('Delete article?', `“${a.title}” and your place in it will be removed from this device.`, 'Delete', true);
  if (!ok) return;
  await library.delete(a.id);
  articles = articles.filter((x) => x !== a);
  if (current?.article === a) closeArticle();
  renderLibrary();
  toast('Deleted.');
}

let askedPersist = false;
function requestPersistentStorage(): void {
  if (askedPersist) return;
  askedPersist = true;
  navigator.storage?.persist?.().catch(() => undefined);
}

// -----------------------------------------------------------------------------
// Add view: paste & import
// -----------------------------------------------------------------------------

const pasteText = $<HTMLTextAreaElement>('#paste-text');
const pasteRead = $<HTMLButtonElement>('#paste-read');
const pasteStats = $('#paste-stats');

function updatePasteStats(): void {
  const words = countWords(pasteText.value);
  pasteRead.disabled = words === 0;
  pasteStats.textContent = words
    ? `${formatNumber(words)} word${words === 1 ? '' : 's'} · ${formatDuration(estimateMinutes(words, player.rate))} at ${formatRate(player.rate)}`
    : '0 words';
}

pasteText.addEventListener('input', updatePasteStats);
$('#paste-clear').addEventListener('click', () => {
  pasteText.value = '';
  updatePasteStats();
  pasteText.focus();
});

const pasteClipboard = $<HTMLButtonElement>('#paste-clipboard');
if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
  pasteClipboard.hidden = false;
  pasteClipboard.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        pasteText.value = text;
        updatePasteStats();
      } else toast('The clipboard is empty.');
    } catch {
      toast('Clipboard access was blocked — long-press the box and choose Paste instead.');
    }
  });
}

pasteRead.addEventListener('click', () => {
  const raw = pasteText.value;
  if (!countWords(raw)) return;
  // Pasting the same text again resumes it instead of making a duplicate.
  const existing = articles.find((a) => a.text === raw);
  const article = existing ?? createArticle(raw, settings.get());
  // Process and start speaking synchronously, inside the tap (required on iOS).
  if (!openArticle(article, { autoplay: true })) return;
  if (!existing) {
    persist(article);
    requestPersistentStorage();
  }
  pasteText.value = '';
  updatePasteStats();
  go('reader');
});

const importForm = $<HTMLFormElement>('#import-form');
const importUrl = $<HTMLInputElement>('#import-url');
const importBtn = $<HTMLButtonElement>('#import-btn');
const importStatus = $('#import-status');

function setImportStatus(text: string, kind: 'info' | 'error' = 'info'): void {
  importStatus.hidden = !text;
  importStatus.textContent = text;
  importStatus.dataset.kind = kind;
}

importForm.addEventListener('submit', (e) => {
  e.preventDefault();
  void importFromUrl(importUrl.value);
});

async function importFromUrl(input: string): Promise<void> {
  let url: string;
  try {
    url = normaliseUrl(input);
  } catch (err) {
    setImportStatus((err as Error).message, 'error');
    return;
  }
  const existing = articles.find((a) => a.source?.url === url);
  if (existing) {
    openArticle(existing);
    importUrl.value = '';
    setImportStatus('');
    go('reader');
    toast('That article is already in your library — opened it.');
    return;
  }
  const s = settings.get();
  importBtn.disabled = true;
  setImportStatus('Fetching the article…');
  try {
    const result = await fetchArticle(url, { fallbackEnabled: s.fallbackEnabled, fallbackEndpoint: s.fallbackEndpoint });
    const article = createArticle(result.text, s, {
      title: result.title,
      source: { url: result.url, via: result.via, service: result.service },
    });
    if (!openArticle(article)) {
      setImportStatus("The page didn't contain any readable text. Try copying and pasting it instead.", 'error');
      return;
    }
    persist(article);
    requestPersistentStorage();
    importUrl.value = '';
    setImportStatus('');
    go('reader');
    toast(
      result.via === 'fallback'
        ? `The site blocked direct import, so the text came from the fallback reader (${result.service}). Press play to listen.`
        : 'Imported. Press play to listen.',
      5000,
    );
  } catch (err) {
    const message =
      err instanceof ImportError ? err.message : "Couldn't import that page. Try copying the text and pasting it instead.";
    setImportStatus(message, 'error');
  } finally {
    importBtn.disabled = false;
  }
}

// -----------------------------------------------------------------------------
// Reader extras: cleaned-text view, text size, download
// -----------------------------------------------------------------------------

$('#view-cleaned').addEventListener('click', () => void showCleanedText());

async function showCleanedText(): Promise<void> {
  if (!current) return;
  const a = current.article;
  const s = settings.get();
  const report = cleanupText(a.text, { urls: s.urlMode });
  const wrap = document.createElement('div');

  const status = document.createElement('p');
  status.textContent = a.cleaned
    ? 'This article is being read with cleanup on. Here is what was taken out.'
    : 'This article is being read as originally pasted. Here is what cleanup would take out.';
  wrap.append(status);

  const summary = document.createElement('p');
  summary.className = 'muted';
  const urlVerb = s.urlMode === 'link' ? 'replaced with “link”' : s.urlMode === 'drop' ? 'removed' : 'kept';
  summary.textContent = `${report.removedLines.length} boilerplate line(s) removed · ${report.footnotes} footnote marker(s) removed · ${report.urls} web address(es) ${urlVerb}.`;
  wrap.append(summary);

  if (report.removedLines.length) {
    const ul = document.createElement('ul');
    ul.className = 'removed-list';
    report.removedLines.slice(0, 50).forEach((line) => {
      const li = document.createElement('li');
      li.textContent = line;
      ul.append(li);
    });
    wrap.append(ul);
  }

  const heading = document.createElement('h3');
  heading.textContent = 'Cleaned text';
  heading.style.margin = '12px 0 0';
  const pre = document.createElement('div');
  pre.className = 'cleaned-text';
  pre.textContent = report.text;
  wrap.append(heading, pre);

  const choice = await openDialog('Cleaned text', wrap, [
    { label: 'Close', value: 'close', kind: 'ghost' },
    a.cleaned
      ? { label: 'Read original text instead', value: 'toggle', kind: 'secondary' }
      : { label: 'Read cleaned text instead', value: 'toggle', kind: 'secondary' },
  ]);
  if (choice !== 'toggle' || current?.article !== a) return;

  const wasPlaying = player.state === 'playing';
  saveProgress();
  a.cleaned = !a.cleaned;
  a.body = a.cleaned ? report.text : a.text;
  a.wordCount = countWords(a.body);
  // segmentCount still refers to the old text, so openArticle maps the position by progress.
  openArticle(a, { autoplay: wasPlaying });
  persist(a);
  toast(a.cleaned ? 'Now reading the cleaned text.' : 'Now reading the original text.');
}

$('#text-smaller').addEventListener('click', () => settings.update({ textSize: settings.get().textSize - 1 }));
$('#text-larger').addEventListener('click', () => settings.update({ textSize: settings.get().textSize + 1 }));

async function downloadAudio(): Promise<void> {
  if (!current || !engine.exportAudio) return;
  try {
    toast('Preparing audio…');
    const blob = await engine.exportAudio(current.article.body, { rate: player.rate, voiceId: player.voiceId });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${current.article.title.replace(/[\\/:*?"<>|]+/g, '').slice(0, 80) || 'article'}.mp3`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  } catch (err) {
    toast(`Couldn't create audio: ${(err as Error).message}`);
  }
}

// -----------------------------------------------------------------------------
// Banner (resume prompts)
// -----------------------------------------------------------------------------

const banner = $('#banner');
let bannerAction: (() => void) | null = null;

function showBanner(text: string, actionLabel: string, action: () => void): void {
  $('#banner-text').textContent = text;
  $('#banner-action').textContent = actionLabel;
  bannerAction = action;
  banner.hidden = false;
}

function hideBanner(): void {
  banner.hidden = true;
  bannerAction = null;
}

$('#banner-action').addEventListener('click', () => {
  const action = bannerAction;
  hideBanner();
  action?.();
});
$('#banner-close').addEventListener('click', hideBanner);

// -----------------------------------------------------------------------------
// Voices
// -----------------------------------------------------------------------------

const voiceSelects = Array.from(document.querySelectorAll<HTMLSelectElement>('[data-voice-select]'));
voiceSelects.forEach((select) => select.addEventListener('change', () => setVoice(select.value || null)));

function voiceLang(): string {
  const id = settings.get().voiceId;
  return voices.find((v) => v.id === id)?.lang ?? '';
}

function renderVoices(): void {
  const id = settings.get().voiceId;
  voiceSelects.forEach((s) => fillVoiceSelect(s, voices, id));
  renderVoiceSelection();
  $('#about-engine').textContent = engine.supported
    ? `Speech: ${engine.name} · ${voices.length} voice${voices.length === 1 ? '' : 's'} available on this device.`
    : "This browser doesn't support speech synthesis.";
}

function renderVoiceSelection(): void {
  const id = settings.get().voiceId;
  const voice = voices.find((v) => v.id === id);
  voiceSelects.forEach((s) => {
    if (s.value !== (voice ? id : '')) s.value = voice ? id! : '';
  });
  bar.setVoiceLabel(voice ? voice.name : 'Default voice');
}

async function loadVoices(): Promise<void> {
  if (!engine.supported) {
    renderVoices();
    toast("This browser can't read text aloud. Try Chrome, Edge or Safari.", 8000);
    return;
  }
  voices = await engine.listVoices();
  renderVoices();
  engine.onVoicesChanged((v) => {
    voices = v;
    renderVoices();
  });
}

// -----------------------------------------------------------------------------
// Settings side effects
// -----------------------------------------------------------------------------

function applyTheme(theme: Settings['theme']): void {
  const root = document.documentElement;
  if (theme === 'system') delete root.dataset.theme;
  else root.dataset.theme = theme;
  requestAnimationFrame(() => {
    const bg = getComputedStyle(document.body).backgroundColor;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg);
  });
}

function applyTextSize(px: number): void {
  document.documentElement.style.setProperty('--reader-size', `${px}px`);
  ($('#text-smaller') as HTMLButtonElement).disabled = px <= TEXT_SIZE_MIN;
  ($('#text-larger') as HTMLButtonElement).disabled = px >= TEXT_SIZE_MAX;
}

settings.subscribe((s, changed) => {
  if ('theme' in changed) applyTheme(s.theme);
  if ('textSize' in changed) applyTextSize(s.textSize);
  if ('autoScroll' in changed) reader.autoScroll = s.autoScroll;
  if ('keepAwake' in changed) {
    if (s.keepAwake && player.state === 'playing') void wakeLock.enable();
    else void wakeLock.disable();
  }
});

matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme(settings.get().theme));

// Keep the body padded by the player's height so nothing hides behind it.
const playerEl = $('#player');
new ResizeObserver(() => {
  const h = playerEl.hidden ? 0 : playerEl.getBoundingClientRect().height;
  document.documentElement.style.setProperty('--player-h', `${Math.ceil(h)}px`);
  // The player grew (e.g. speed panel opened): keep the current sentence clear of it.
  reader.follow();
}).observe(playerEl);

// -----------------------------------------------------------------------------
// Keyboard shortcuts (desktop)
// -----------------------------------------------------------------------------

document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  const target = e.target as HTMLElement;
  if (target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return;
  if (($('#dialog') as HTMLDialogElement).open || !current) return;
  switch (e.key) {
    case ' ':
    case 'Spacebar':
      e.preventDefault();
      // Stop a focused button from also "clicking" on key-up.
      if (target.closest('button, a')) (target as HTMLElement).blur();
      player.toggle();
      break;
    case 'ArrowLeft':
      e.preventDefault();
      player.prev();
      break;
    case 'ArrowRight':
      e.preventDefault();
      player.next();
      break;
    case 'ArrowUp':
      e.preventDefault();
      setRate(player.rate + 0.1);
      break;
    case 'ArrowDown':
      e.preventDefault();
      setRate(player.rate - 0.1);
      break;
  }
});

// -----------------------------------------------------------------------------
// Background / lifecycle
// -----------------------------------------------------------------------------

let playingWhenHidden = false;

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    playingWhenHidden = player.state === 'playing';
    saveProgress();
    return;
  }
  if (playingWhenHidden) {
    playingWhenHidden = false;
    // Many phones stop speech when the screen locks or the app is backgrounded.
    if (player.state === 'playing' && !engine.isActive) {
      player.pause();
      showBanner('Reading stopped while the app was in the background.', 'Resume', () => player.play());
    }
  }
});

window.addEventListener('pagehide', () => saveProgress());

// -----------------------------------------------------------------------------
// Startup
// -----------------------------------------------------------------------------

interface PositionBackup {
  id: string;
  position: number;
  progress: number;
  finished: boolean;
  t: number;
}

function handleShareTarget(): boolean {
  const params = new URLSearchParams(location.search);
  if (!params.has('share')) return false;
  const text = params.get('text') ?? '';
  const sharedUrl = params.get('url') || text.match(/https?:\/\/\S+/)?.[0] || '';
  history.replaceState(null, '', location.pathname + '#/add');
  if (sharedUrl && countWords(text.replace(sharedUrl, '')) < 40) {
    importUrl.value = sharedUrl;
    void importFromUrl(sharedUrl);
  } else if (text) {
    pasteText.value = text;
    updatePasteStats();
  }
  return true;
}

async function init(): Promise<void> {
  const s = settings.get();
  applyTheme(s.theme);
  applyTextSize(s.textSize);
  reader.autoScroll = s.autoScroll;
  player.setRate(s.rate);
  player.setVoice(s.voiceId);
  updatePasteStats();

  articles = await library.list();
  libraryView.setWarning(!library.persistent);

  // The localStorage backup may be newer than IndexedDB if the page closed mid-write.
  const backup = kv.get<PositionBackup>('pos');
  if (backup) {
    const a = articles.find((x) => x.id === backup.id);
    if (a && backup.t > a.updatedAt) {
      Object.assign(a, { position: backup.position, progress: backup.progress, finished: backup.finished, updatedAt: backup.t });
      persist(a);
    }
  }

  const shared = handleShareTarget();
  const last = articles.find((a) => a.id === kv.get<string>('last'));
  if (last && openArticle(last) && !shared && last.position > 0 && !last.finished) {
    showBanner(`Continue “${last.title}” from ${Math.round(last.progress * 100)}%?`, 'Resume', () => player.play());
  }
  route();
  await loadVoices();
}

void init();

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service worker registration failed', err));
  });
}
