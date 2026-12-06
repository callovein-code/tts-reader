import { icons } from './icons';

export function $<T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`Missing element: ${selector}`);
  return el;
}

/** Fill every [data-icon] placeholder with its SVG. */
export function renderIcons(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-icon]').forEach((el) => {
    const name = el.dataset.icon as keyof typeof icons;
    if (icons[name] && !el.firstElementChild) el.innerHTML = icons[name];
  });
}

export function setIcon(el: HTMLElement, name: keyof typeof icons): void {
  const holder = el.querySelector<HTMLElement>('[data-icon]') ?? el;
  if (holder.dataset.icon === name && holder.firstElementChild) return;
  holder.dataset.icon = name;
  holder.innerHTML = icons[name];
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;

export function toast(message: string, ms = 3500): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, ms);
}

export interface DialogButton {
  label: string;
  value: string;
  kind?: 'primary' | 'secondary' | 'ghost' | 'danger';
}

/** Show the shared <dialog>. Resolves with the clicked button's value ('' if dismissed). */
export function openDialog(title: string, body: Node | string, buttons: DialogButton[]): Promise<string> {
  const dialog = $<HTMLDialogElement>('#dialog');
  $('#dialog-title').textContent = title;
  const bodyEl = $('#dialog-body');
  bodyEl.replaceChildren();
  if (typeof body === 'string') {
    const p = document.createElement('p');
    p.textContent = body;
    bodyEl.append(p);
  } else {
    bodyEl.append(body);
  }
  const actions = $('#dialog-actions');
  actions.replaceChildren(
    ...buttons.map((b) => {
      const btn = document.createElement('button');
      btn.className = `btn btn--${b.kind ?? 'ghost'}`;
      btn.value = b.value;
      btn.textContent = b.label;
      return btn;
    }),
  );
  return new Promise((resolve) => {
    dialog.returnValue = '';
    dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true });
    dialog.showModal();
  });
}

export async function confirmDialog(title: string, message: string, okLabel: string, danger = false): Promise<boolean> {
  const result = await openDialog(title, message, [
    { label: 'Cancel', value: 'cancel', kind: 'ghost' },
    { label: okLabel, value: 'ok', kind: danger ? 'danger' : 'primary' },
  ]);
  return result === 'ok';
}

export async function promptDialog(title: string, label: string, value: string): Promise<string | null> {
  const wrap = document.createElement('div');
  wrap.className = 'field';
  const id = `prompt-${Date.now()}`;
  const lab = document.createElement('label');
  lab.className = 'label';
  lab.htmlFor = id;
  lab.textContent = label;
  const input = document.createElement('input');
  input.className = 'input';
  input.id = id;
  input.value = value;
  input.autocomplete = 'off';
  wrap.append(lab, input);
  // Enter submits the form with the primary button's value.
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      ($('#dialog') as HTMLDialogElement).close('ok');
    }
  });
  const done = openDialog(title, wrap, [
    { label: 'Cancel', value: 'cancel', kind: 'ghost' },
    { label: 'Save', value: 'ok', kind: 'primary' },
  ]);
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
  const result = await done;
  return result === 'ok' ? input.value.trim() : null;
}

export function formatDate(ts: number): string {
  try {
    return new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' }).format(ts);
  } catch {
    return new Date(ts).toDateString();
  }
}

export function formatNumber(n: number): string {
  try {
    return new Intl.NumberFormat().format(n);
  } catch {
    return String(n);
  }
}

export function formatRate(rate: number): string {
  const s = String(Math.round(rate * 100) / 100);
  return `${s.includes('.') ? s : `${s}.0`}×`;
}
