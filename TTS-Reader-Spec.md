# TTS Article Reader — Build Spec for Claude Code

## Goal
A web app (works on phone and desktop) where I paste or import an article and listen to it read aloud with the browser's built-in voices (Web Speech API). I control the playback speed, and the voice stays natural-sounding at every speed: faster or slower, never higher or lower pitched.

## Tech stack
- Vite + vanilla TypeScript, no UI framework. Keep the dependency list small.
- Speech: `window.speechSynthesis` / `SpeechSynthesisUtterance` only. No paid APIs.
- Storage: IndexedDB for saved articles (use the `idb` package or a thin wrapper) and localStorage for settings.
- Make it an installable PWA (manifest + service worker) so it works offline once loaded and can be added to a phone home screen.
- Responsive and mobile-first, with large touch targets. Support light and dark themes (follow the system setting).
- Article text extraction: `@mozilla/readability`.

## Core principle: keep pitch steady
- Always set `utterance.pitch = 1.0`. Speed is controlled only through `utterance.rate`, and the speech engine keeps pitch steady at any rate.
- Never fake speed changes by resampling audio.

## Features

### 1. Text input
- Large textarea for pasting text, with a "Read" button.
- Show word count and estimated listening time at the current speed (assume ~170 words per minute at 1×).

### 2. Playback controls
- Play / Pause / Stop.
- Speed slider from 0.5× to 3.0× in 0.1 steps, plus preset chips (0.75×, 1×, 1.25×, 1.5×, 2×). Some voices cap or distort above 2×, so show a small hint when the speed is above 2×.
- Changing the speed during playback takes effect right away: cancel and restart the current sentence at the new rate.
- Voice picker listing `speechSynthesis.getVoices()` (handle the async `voiceschanged` event). Group voices by language and put the browser's default language first. Remember the chosen voice.
- Keyboard shortcuts on desktop: Space = play/pause, ←/→ = previous/next sentence, ↑/↓ = speed ±0.1.

### 3. Sentence chunking (required for reliability)
- Split the text into paragraphs and then sentences, using `Intl.Segmenter` with granularity `sentence` and a regex fallback.
- Speak one sentence per utterance and queue the next in `onend`. This avoids Chrome's bug where long utterances stop after ~15 seconds, and it makes skipping and resuming accurate.
- Very long sentences (over ~250 characters) are split further at commas or semicolons.
- Work around Chrome's pause/resume bugs by implementing pause as "cancel and remember the sentence index", and resume as "speak from that index".

### 4. Follow-along highlighting
- A reading view that shows the article and highlights the current sentence.
- Auto-scroll keeps the current sentence in view. Pause auto-scroll when the user scrolls by hand, and show a "Jump to current" button.
- Where the voice fires `onboundary` word events, also highlight the current word. If it doesn't, sentence highlighting alone is fine.
- Tap or click any sentence to start reading from there.

### 5. Navigation
- Previous and next sentence buttons.
- Previous and next paragraph buttons.
- A progress bar showing the position in the article (by sentence index), with drag to seek.

### 6. Remember position / library
- Every pasted or imported article is saved to a Library with a title (first line, or the page title for imports), date added, progress % and last-read sentence index.
- Reopening an article resumes from where I left off.
- Library actions: open, rename, delete, mark finished.
- Save progress at least every sentence change, and on `visibilitychange` / `pagehide`.

### 7. Import from URL
- A field to paste an article URL.
- Fetch the page and run Readability to keep only the title and main text.
- Many sites block cross-origin fetches (CORS). Handle this:
  1. Try a direct `fetch`.
  2. If that fails, use a configurable fallback reader endpoint (default: `https://r.jina.ai/<url>`, which returns clean article text). Make this a setting I can change or turn off, and say in the UI when the fallback was used.
  3. If both fail, show a friendly message suggesting I copy and paste the text instead.

### 8. Text cleanup (toggle, on by default)
Before splitting into sentences, remove or normalise:
- Lines like "Advertisement", "Sponsored", "Subscribe", "Sign up for our newsletter", "Read more", "Share this article", "Related:".
- Footnote markers like `[1]`, `[citation needed]`, superscript numbers.
- Bare URLs (replace with "link" or drop them; make this a setting).
- Repeated whitespace and line breaks inside paragraphs.
- Show a "View cleaned text" option so I can check what was removed.

### 9. Download audio (see limitation)
The Web Speech API cannot export audio, so a true MP3 download isn't possible with browser voices.
- For now, add the "Download audio" button disabled, with a tooltip: "Available when a premium voice is added."
- Structure the speech code behind a `SpeechEngine` interface (`speak`, `pause`, `resume`, `stop`, `setRate`, `listVoices`, optional `exportAudio`) so a cloud or local voice engine (e.g. OpenAI TTS, ElevenLabs, Kokoro) can be added later and enable this button.

## Mobile notes
- iOS/Safari only allows speech to start from a user tap, so the first `speak()` must be inside a click handler.
- On many phones, speech stops when the screen locks or the browser goes to the background. Detect this on `visibilitychange`, save the position, and show a "Resume" prompt when I come back. Use the Wake Lock API (where supported) to keep the screen on during playback, with a toggle.
- Use the Media Session API so lock-screen and headphone play/pause buttons control playback where the browser allows it.

## Settings (persisted)
Voice, speed, cleanup on/off, URL handling, fallback reader endpoint, auto-scroll on/off, keep-screen-on toggle, theme override, text size in the reading view.

## Project structure (suggested)
```
src/
  main.ts
  engine/SpeechEngine.ts        # interface
  engine/WebSpeechEngine.ts     # Web Speech implementation
  text/segment.ts               # paragraph + sentence splitting
  text/cleanup.ts               # cleanup rules
  import/fetchArticle.ts        # URL fetch + Readability + fallback
  store/library.ts              # IndexedDB
  store/settings.ts
  ui/player.ts
  ui/reader.ts                  # highlighted reading view
  ui/library.ts
  ui/settings.ts
public/manifest.webmanifest
```

## Testing
- Unit tests (Vitest) for `segment.ts` (abbreviations like "Dr.", "e.g.", "U.S.", decimals, quotes, ellipses) and `cleanup.ts`.
- Mock `speechSynthesis` in tests so the player's queue, skip, pause/resume and rate-change logic can be tested without audio.
- Manual check on Chrome desktop, Edge, Safari on iPhone, and Chrome on Android.

## Build order
1. Paste text → sentence chunking → play/pause/stop with speed and voice.
2. Highlighted reading view, tap-to-jump, prev/next, progress bar.
3. Library with saved position.
4. Text cleanup.
5. URL import.
6. PWA, Media Session, Wake Lock, keyboard shortcuts.
7. Disabled download button and `SpeechEngine` abstraction check.

## Done when
- I can paste a 3,000-word article, press play, change speed from 0.75× to 2× mid-sentence with no pitch change, skip around, close the tab, reopen it and resume at the same sentence.
- It installs to my phone home screen and works offline for saved articles.
