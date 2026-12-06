import { DEFAULT_FALLBACK_ENDPOINT, type Settings, type SettingsStore } from '../store/settings';
import { $, formatRate } from './common';

/** Binds the Settings view's form controls to the settings store (two-way). */
export class SettingsView {
  private rate = $<HTMLInputElement>('#set-rate');
  private rateOut = $('#set-rate-out');
  private keepAwake = $<HTMLInputElement>('#set-keepawake');
  private autoScroll = $<HTMLInputElement>('#set-autoscroll');
  private textSize = $<HTMLInputElement>('#set-textsize');
  private textSizeOut = $('#set-textsize-out');
  private theme = $<HTMLSelectElement>('#set-theme');
  private cleanup = $<HTMLInputElement>('#set-cleanup');
  private urlMode = $<HTMLSelectElement>('#set-urlmode');
  private fallback = $<HTMLInputElement>('#set-fallback');
  private endpoint = $<HTMLInputElement>('#set-endpoint');

  constructor(
    store: SettingsStore,
    opts: { wakeLockSupported: boolean; onRate(rate: number): void },
  ) {
    this.rate.addEventListener('input', () => (this.rateOut.textContent = formatRate(Number(this.rate.value))));
    this.rate.addEventListener('change', () => opts.onRate(Number(this.rate.value)));
    this.keepAwake.addEventListener('change', () => store.update({ keepAwake: this.keepAwake.checked }));
    this.autoScroll.addEventListener('change', () => store.update({ autoScroll: this.autoScroll.checked }));
    this.textSize.addEventListener('input', () => store.update({ textSize: Number(this.textSize.value) }));
    this.theme.addEventListener('change', () => store.update({ theme: this.theme.value as Settings['theme'] }));
    this.cleanup.addEventListener('change', () => store.update({ cleanup: this.cleanup.checked }));
    this.urlMode.addEventListener('change', () => store.update({ urlMode: this.urlMode.value as Settings['urlMode'] }));
    this.fallback.addEventListener('change', () => store.update({ fallbackEnabled: this.fallback.checked }));
    this.endpoint.addEventListener('change', () => {
      const value = this.endpoint.value.trim();
      if (value && !/^https?:\/\//i.test(value)) {
        this.endpoint.setCustomValidity('Use an http:// or https:// address.');
        this.endpoint.reportValidity();
        return;
      }
      this.endpoint.setCustomValidity('');
      store.update({ fallbackEndpoint: value });
    });
    $('#set-endpoint-reset').addEventListener('click', () => {
      this.endpoint.setCustomValidity('');
      store.update({ fallbackEndpoint: DEFAULT_FALLBACK_ENDPOINT, fallbackEnabled: true });
    });

    if (!opts.wakeLockSupported) {
      this.keepAwake.disabled = true;
      $('#set-keepawake-hint').textContent = "This browser can't keep the screen on.";
    }

    store.subscribe((s) => this.render(s));
    this.render(store.get());
  }

  render(s: Settings): void {
    this.rate.value = String(s.rate);
    this.rateOut.textContent = formatRate(s.rate);
    this.keepAwake.checked = s.keepAwake && !this.keepAwake.disabled;
    this.autoScroll.checked = s.autoScroll;
    this.textSize.value = String(s.textSize);
    this.textSizeOut.textContent = `${s.textSize} px`;
    this.theme.value = s.theme;
    this.cleanup.checked = s.cleanup;
    this.urlMode.value = s.urlMode;
    this.urlMode.disabled = !s.cleanup;
    this.fallback.checked = s.fallbackEnabled;
    if (document.activeElement !== this.endpoint) this.endpoint.value = s.fallbackEndpoint;
    this.endpoint.disabled = !s.fallbackEnabled;
  }
}
