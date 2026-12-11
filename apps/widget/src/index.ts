// ChatHound embeddable widget loader (skeleton).
// Usage on a store page:
//   <script src="https://your-chathound.example/widget/widget.js" data-store="STORE_ID" async></script>
// The real chat UI lands in M5 (see docs/plan.md).

interface ChatHoundConfig {
  storeId: string;
  apiBase: string;
}

function readConfig(): ChatHoundConfig | null {
  const script = document.currentScript as HTMLScriptElement | null;
  const storeId = script?.dataset.store;
  if (!script || !storeId) return null;
  return { storeId, apiBase: new URL(script.src).origin };
}

const config = readConfig();
if (config) {
  // Placeholder: mount point only, no UI yet.
  const host = document.createElement('div');
  host.id = 'chathound-widget';
  host.dataset.store = config.storeId;
  document.body.appendChild(host);
}
