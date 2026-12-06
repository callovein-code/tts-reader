import type { Article } from '../store/library';
import { $, formatDate, formatNumber } from './common';

export interface LibraryHandlers {
  open(article: Article): void;
  rename(article: Article): void;
  toggleFinished(article: Article): void;
  remove(article: Article): void;
}

export class LibraryView {
  private list = $<HTMLUListElement>('#library-list');
  private empty = $('#library-empty');
  private count = $('#library-count');
  private articles: Article[] = [];

  constructor(handlers: LibraryHandlers) {
    this.list.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest<HTMLButtonElement>('button[data-act]');
      const item = btn?.closest<HTMLElement>('[data-id]');
      if (!btn || !item) return;
      const article = this.articles.find((a) => a.id === item.dataset.id);
      if (!article) return;
      switch (btn.dataset.act) {
        case 'open':
          handlers.open(article);
          break;
        case 'rename':
          handlers.rename(article);
          break;
        case 'finish':
          handlers.toggleFinished(article);
          break;
        case 'delete':
          handlers.remove(article);
          break;
      }
    });
  }

  setWarning(show: boolean): void {
    $('#library-warning').hidden = !show;
  }

  render(articles: Article[], currentId: string | null): void {
    this.articles = articles;
    this.empty.hidden = articles.length > 0;
    this.count.textContent = articles.length ? `${articles.length} article${articles.length === 1 ? '' : 's'}` : '';
    this.list.replaceChildren(...articles.map((a) => this.item(a, a.id === currentId)));
  }

  private item(a: Article, isCurrent: boolean): HTMLLIElement {
    const li = document.createElement('li');
    li.className = `lib-item${isCurrent ? ' is-current' : ''}`;
    li.dataset.id = a.id;

    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'lib-item__open';
    open.dataset.act = 'open';

    const title = document.createElement('span');
    title.className = 'lib-item__title';
    title.textContent = a.title;

    const meta = document.createElement('span');
    meta.className = 'lib-item__meta';
    const pct = a.finished ? 100 : Math.round(a.progress * 100);
    const parts = [`Added ${formatDate(a.createdAt)}`, `${formatNumber(a.wordCount)} words`];
    if (a.source?.url) {
      try {
        parts.push(new URL(a.source.url).hostname.replace(/^www\./, ''));
      } catch {
        /* ignore */
      }
    }
    for (const p of parts) {
      const s = document.createElement('span');
      s.textContent = p;
      meta.append(s);
    }
    const badge = document.createElement('span');
    badge.className = a.finished ? 'badge badge--done' : 'badge';
    badge.textContent = a.finished ? 'Finished' : isCurrent ? `Now reading · ${pct}%` : `${pct}%`;
    meta.append(badge);

    const meter = document.createElement('span');
    meter.className = 'meter';
    meter.setAttribute('role', 'progressbar');
    meter.setAttribute('aria-label', 'Progress');
    meter.setAttribute('aria-valuemin', '0');
    meter.setAttribute('aria-valuemax', '100');
    meter.setAttribute('aria-valuenow', String(pct));
    const fill = document.createElement('span');
    fill.style.width = `${pct}%`;
    meter.append(fill);

    open.append(title, meta, meter);

    const actions = document.createElement('div');
    actions.className = 'lib-item__actions';
    const action = (act: string, label: string, kind = 'ghost') => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn btn--${kind} btn--small`;
      b.dataset.act = act;
      b.textContent = label;
      b.setAttribute('aria-label', `${label}: ${a.title}`);
      return b;
    };
    actions.append(
      action('open', a.progress > 0 && !a.finished ? 'Resume' : 'Open'),
      action('rename', 'Rename'),
      action('finish', a.finished ? 'Mark unread' : 'Mark finished'),
      action('delete', 'Delete', 'danger'),
    );

    li.append(open, actions);
    return li;
  }
}
