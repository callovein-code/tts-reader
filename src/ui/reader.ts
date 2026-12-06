import type { Segment, SegmentedText } from '../text/segment';

/**
 * The highlighted reading view: renders segments as tappable spans,
 * highlights the current sentence (and word, where the voice reports word
 * boundaries), and keeps the current sentence in view unless the user has
 * scrolled away by hand.
 */

export interface ReaderElements {
  container: HTMLElement;
  body: HTMLElement;
  title: HTMLElement;
  meta: HTMLElement;
  jump: HTMLButtonElement;
  header: HTMLElement;
  player: HTMLElement;
}

const reduceMotion = () =>
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

function normalise(s: string): string {
  return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

export class ReaderView {
  private spans: HTMLSpanElement[] = [];
  private segments: Segment[] = [];
  private current = -1;
  private wordOn = -1;
  /** The user scrolled by hand; stop following until they jump back or tap a sentence. */
  private manual = false;
  private programmatic = false;
  private programmaticTimer: ReturnType<typeof setTimeout> | undefined;
  private active = false;
  private rafPending = false;
  autoScroll = true;

  constructor(
    private els: ReaderElements,
    private onSelect: (index: number) => void,
  ) {
    els.body.addEventListener('click', (e) => {
      const span = (e.target as Element).closest<HTMLElement>('.s');
      if (!span) return;
      // Don't hijack a text selection.
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim()) return;
      this.manual = false;
      this.onSelect(Number(span.dataset.i));
      this.updateJump();
    });

    els.jump.addEventListener('click', () => {
      this.manual = false;
      this.scrollToCurrent(true);
      this.updateJump();
    });

    const markManual = () => {
      if (!this.active || !this.spans.length) return;
      this.manual = true;
      this.scheduleJumpUpdate();
    };
    window.addEventListener('wheel', markManual, { passive: true });
    window.addEventListener('touchmove', markManual, { passive: true });
    window.addEventListener('keydown', (e) => {
      if (['PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) markManual();
    });
    window.addEventListener(
      'scroll',
      () => {
        // Scrolls we didn't start (e.g. dragging the scrollbar) also count as manual.
        if (!this.programmatic && this.active && this.spans.length) this.manual = true;
        this.scheduleJumpUpdate();
      },
      { passive: true },
    );
    window.addEventListener('scrollend', () => {
      this.programmatic = false;
      this.scheduleJumpUpdate();
    });
    window.addEventListener('resize', () => this.scheduleJumpUpdate());
  }

  get hasDocument(): boolean {
    return this.spans.length > 0;
  }

  render(title: string, meta: string, doc: SegmentedText, lang = ''): void {
    const { body } = this.els;
    this.segments = doc.segments;
    this.spans = [];
    this.current = -1;
    this.wordOn = -1;
    this.manual = false;

    const frag = document.createDocumentFragment();
    let p: HTMLParagraphElement | null = null;
    let paraIndex = -1;
    for (const seg of doc.segments) {
      if (seg.paragraph !== paraIndex || !p) {
        p = document.createElement('p');
        frag.append(p);
        paraIndex = seg.paragraph;
      } else {
        p.append(' ');
      }
      const span = document.createElement('span');
      span.className = 's';
      span.dataset.i = String(seg.index);
      span.textContent = seg.text;
      p.append(span);
      this.spans.push(span);
    }

    // Style short, unpunctuated single-sentence paragraphs as headings.
    const paragraphs = Array.from(frag.children) as HTMLParagraphElement[];
    paragraphs.forEach((para) => {
      const text = para.textContent ?? '';
      if (para.children.length === 1 && text.length < 90 && !/[.!?:;,"'”’)]$/.test(text.trim())) {
        para.classList.add('p--heading');
      }
    });

    // If the text starts with the title, show that paragraph as the title instead of repeating it.
    const first = paragraphs[0];
    const titleInBody = !!first && normalise(first.textContent ?? '') === normalise(title);
    this.els.title.hidden = titleInBody;
    this.els.title.textContent = title;
    if (titleInBody) {
      first.classList.remove('p--heading');
      first.classList.add('p--title');
      first.setAttribute('role', 'heading');
      first.setAttribute('aria-level', '1');
    }

    this.els.meta.textContent = meta;
    body.lang = lang;
    body.replaceChildren(frag);
    this.els.container.hidden = false;
    this.updateJump();
  }

  setMeta(meta: string): void {
    this.els.meta.textContent = meta;
  }

  setTitle(title: string): void {
    this.els.title.textContent = title;
  }

  clear(): void {
    this.segments = [];
    this.spans = [];
    this.current = -1;
    this.els.body.replaceChildren();
    this.els.container.hidden = true;
    this.updateJump();
  }

  setActive(active: boolean): void {
    this.active = active;
    if (active && this.spans.length) {
      this.manual = false;
      requestAnimationFrame(() => this.scrollToCurrent(false, true));
    }
    this.updateJump();
  }

  setCurrent(index: number): void {
    if (index === this.current) return;
    const prev = this.spans[this.current];
    if (prev) {
      prev.classList.remove('is-current');
      prev.removeAttribute('aria-current');
      if (this.wordOn === this.current) prev.textContent = this.segments[this.current].text;
    }
    this.wordOn = -1;
    this.current = index;
    const span = this.spans[index];
    if (!span) return;
    span.classList.add('is-current');
    span.setAttribute('aria-current', 'true');
    if (this.active && this.autoScroll && !this.manual) this.scrollToCurrent(true);
    this.scheduleJumpUpdate();
  }

  /** Re-check that the current sentence is in view (e.g. after the layout changed). */
  follow(): void {
    if (this.active && this.autoScroll && !this.manual) this.scrollToCurrent(true);
    this.scheduleJumpUpdate();
  }

  /** Highlight a word inside the current sentence. */
  setWord(index: number, charIndex: number, charLength: number): void {
    if (index !== this.current) return;
    const span = this.spans[index];
    const text = this.segments[index]?.text;
    if (!span || !text || charIndex < 0 || charIndex >= text.length) return;
    const end = Math.min(text.length, charIndex + Math.max(1, charLength));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(charIndex, end);
    span.replaceChildren(text.slice(0, charIndex), mark, text.slice(end));
    this.wordOn = index;
  }

  clearWord(): void {
    const span = this.spans[this.wordOn];
    if (span) span.textContent = this.segments[this.wordOn].text;
    this.wordOn = -1;
  }

  private visibleBand(): { top: number; bottom: number } {
    const top = Math.max(0, this.els.header.getBoundingClientRect().bottom);
    const playerTop = this.els.player.hidden ? window.innerHeight : this.els.player.getBoundingClientRect().top;
    return { top, bottom: Math.max(top + 100, playerTop) };
  }

  private isCurrentVisible(): boolean {
    const span = this.spans[this.current];
    if (!span) return true;
    const r = span.getBoundingClientRect();
    const band = this.visibleBand();
    return r.bottom > band.top + 8 && r.top < band.bottom - 8;
  }

  /** Scroll so the current sentence sits about a third of the way down the visible area. */
  scrollToCurrent(smooth: boolean, force = false): void {
    const span = this.spans[this.current];
    if (!span) return;
    const r = span.getBoundingClientRect();
    const band = this.visibleBand();
    const height = band.bottom - band.top;
    // Leave it alone while it's comfortably in view.
    if (!force && r.top >= band.top + height * 0.08 && r.bottom <= band.bottom - height * 0.3) return;
    const target = Math.max(0, window.scrollY + r.top - band.top - height * 0.3);
    if (Math.abs(target - window.scrollY) < 2) return;
    this.programmatic = true;
    clearTimeout(this.programmaticTimer);
    // Fallback for browsers without `scrollend`.
    this.programmaticTimer = setTimeout(() => {
      this.programmatic = false;
    }, smooth ? 1200 : 150);
    window.scrollTo({ top: target, behavior: smooth && !reduceMotion() ? 'smooth' : 'auto' });
  }

  private scheduleJumpUpdate(): void {
    if (this.rafPending) return;
    this.rafPending = true;
    requestAnimationFrame(() => {
      this.rafPending = false;
      this.updateJump();
    });
  }

  private updateJump(): void {
    const show =
      this.active && this.spans.length > 0 && this.current >= 0 && (this.manual || !this.autoScroll) && !this.isCurrentVisible();
    this.els.jump.hidden = !show;
  }
}
