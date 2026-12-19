// ChatHound embeddable chat widget.
// Usage on a store page:
//   <script src="https://your-chathound.example/widget/widget.js" data-channel="wg_xxx" async></script>
import { Api, type WidgetConfig } from './api';
import { Widget, type Identity } from './widget';

interface ChatHoundApi {
  open(): void;
  close(): void;
  identify(p: Identity): void;
}

declare global {
  interface Window {
    ChatHound?: ChatHoundApi;
    /** Set by the store page before widget.js loads, e.g. { identity: { email, expires, identifierHash } }. */
    ChatHoundSettings?: { identity?: Identity };
  }
}

(function boot() {
  if (window.ChatHound || document.getElementById('chathound-widget')) return; // already loaded

  const script = (document.currentScript as HTMLScriptElement | null) ?? document.querySelector<HTMLScriptElement>('script[data-channel]');
  const key = script?.dataset.channel;
  if (!script || !key) return;
  let apiBase: string;
  try {
    apiBase = new URL(script.src, location.href).origin;
  } catch {
    return;
  }

  let widget: Widget | null = null;
  let queue: Array<(w: Widget) => void> = [];
  const call = (fn: (w: Widget) => void) => (widget ? fn(widget) : queue.push(fn));
  window.ChatHound = {
    open: () => call((w) => w.open()),
    close: () => call((w) => w.close()),
    identify: (p) => call((w) => w.identify(p)),
  };

  const api = new Api(`${apiBase}/v1/widget/${encodeURIComponent(key)}`, `chathound:${key}`);
  const domReady = new Promise<void>((resolve) => {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => resolve(), { once: true });
    else resolve();
  });

  api
    .req<WidgetConfig>('GET', '/config')
    .then(async (cfg) => {
      // origin_not_allowed (403) or any other failure lands in catch: render nothing.
      if (!cfg || (!cfg.online && cfg.offlineMode === 'hide')) return;
      await domReady;
      const w = new Widget(cfg, api, key);
      w.mount();
      widget = w;
      const preset = window.ChatHoundSettings?.identity;
      if (preset) w.identify(preset);
      for (const fn of queue) fn(w);
      queue = [];
    })
    .catch(() => {});
})();
