# TTS Reader

Paste or import an article and listen to it read aloud with your browser's built-in voices. Speed changes never change pitch. It works offline and can be installed to a phone's home screen.

Built with Vite and vanilla TypeScript. Runtime dependencies: `idb` and `@mozilla/readability`.

## Commands

```bash
npm install
npm run dev        # dev server at http://localhost:5173 (no service worker in dev)
npm test           # Vitest unit tests
npm run build      # type-check + production build into dist/ (includes sw.js)
npm run preview    # serve dist/ at http://localhost:4173 (service worker active)
npm run icons      # regenerate PNG icons in public/icons
```

## Putting it on your phone

Installing a PWA and running its service worker both need **HTTPS** (localhost is the only exception). Upload `dist/` to any static host, for example GitHub Pages, Netlify, Cloudflare Pages or Vercel. The build uses relative paths, so it also works from a sub-folder. Then:

- **Android (Chrome):** open the site, then use ⋮ → *Install app*. Once installed, *Share → TTS Reader* from another app sends it a link or text.
- **iPhone (Safari):** open the site, then use Share → *Add to Home Screen*.

To test on a phone over your local network without HTTPS, run `npm run dev -- --host`. Speech works this way, but install and offline mode don't.

## How it works

| Area | File |
| --- | --- |
| Engine interface (`speak`, `pause`, `resume`, `stop`, `setRate`, `listVoices`, optional `exportAudio`) | `src/engine/SpeechEngine.ts` |
| Web Speech implementation | `src/engine/WebSpeechEngine.ts` |
| Sentence queue, navigation, rate | `src/player/Player.ts` |
| Paragraph and sentence splitting | `src/text/segment.ts` |
| Cleanup rules | `src/text/cleanup.ts` |
| URL import (direct fetch → fallback reader → friendly error) | `src/import/fetchArticle.ts` |
| Library (IndexedDB) and settings (localStorage) | `src/store/` |
| Reader view, player bar, library, settings UI | `src/ui/` |
| Media Session and Wake Lock | `src/platform/platform.ts` |
| Service worker template (precache list injected at build) | `sw/sw.js` + plugin in `vite.config.ts` |

Notes on how speech is handled:

- **Pitch stays at 1.0.** Speed is set only through `utterance.rate`.
- **One sentence per utterance.** Sentences come from `Intl.Segmenter`, with a regex fallback. A merge pass fixes false breaks after "Dr.", "e.g.", "U.S.", initials and ellipses. Sentences over 250 characters are split further at semicolons or commas.
- **Pause means cancel and remember.** Resume and speed or voice changes restart from the current word when the voice reports word boundaries, and from the start of the sentence otherwise. Each utterance gets a generation number, so a late `onend` from a cancelled utterance can't skip a sentence.
- **Watchdog.** If an engine never fires `onend`, the player moves to the next sentence anyway. Chrome's network ("Google …") voices stop after about 15 seconds, so they get a periodic pause/resume to keep going.
- **Saving your place.** Progress is saved on every sentence change and on `visibilitychange` and `pagehide`. A copy also goes to localStorage, in case the IndexedDB write doesn't finish while the page closes.
- **Lock screen and headphone buttons.** When the screen locks or the app goes to the background, the app saves your place. If speech stopped, a *Resume* prompt appears when you come back. Most browsers only route these buttons to pages that are playing media, so a silent audio loop (generated in memory) runs during playback. It's skipped on iOS.

## Importing from a link

Most sites block cross-origin requests, so a direct fetch usually fails. The app then uses the fallback reader set in Settings (default `https://r.jina.ai/`). The article's **URL** is sent to that service. An endpoint that returns HTML, such as a CORS proxy, also works, because the app runs the result through Readability. Use `{url}` or `{encodedUrl}` in the address to control where the link is inserted. If both attempts fail, the app suggests copying and pasting the text instead.

## Download audio

The button is disabled because the Web Speech API can't export audio. A future engine (cloud or local, e.g. OpenAI TTS, ElevenLabs, Kokoro) can implement `SpeechEngine.exportAudio()`, and the button enables itself automatically.

## Manual test checklist

Run through this in Chrome (desktop), Edge, Safari on iPhone and Chrome on Android:

- [ ] Paste a ~3,000-word article, press **Read**: speech starts and the current sentence is highlighted
- [ ] Change speed from 0.75× to 2× mid-sentence: takes effect right away, pitch unchanged
- [ ] Prev/next sentence, prev/next paragraph, drag the progress bar, tap a sentence
- [ ] Scroll away by hand: auto-scroll pauses and "Jump to current" appears
- [ ] Close the tab, reopen: same article, same sentence, Resume prompt shown
- [ ] Library: open, rename, mark finished, delete
- [ ] Import a URL; check the "via r.jina.ai" note when the fallback is used
- [ ] Lock the phone mid-sentence, unlock: Resume prompt
- [ ] Headphone / lock-screen play-pause (Android Chrome, desktop media keys)
- [ ] Keyboard: Space, ←/→, ↑/↓
- [ ] Install to home screen, go offline (airplane mode), open a saved article and play it
- [ ] Light/dark follows the system; theme override and text size in Settings
