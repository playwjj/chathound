type Child = Node | string | null | undefined | false;

/** Tiny element helper. String children become text nodes, never HTML. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Record<string, string> | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) for (const k in attrs) k === 'class' ? (el.className = attrs[k]) : el.setAttribute(k, attrs[k]);
  for (const c of children) if (c) el.append(c);
  return el;
}

/** Static, trusted SVG markup only (never server data). */
export function icon(svg: string): HTMLElement {
  const s = document.createElement('span');
  s.className = 'ic';
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = svg;
  return s;
}

export function safeLink(url: string, label?: string): HTMLAnchorElement | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return h('a', { href: u.href, target: '_blank', rel: 'noopener noreferrer' }, label ?? url);
  } catch {
    return null;
  }
}

const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;

/** Plain text with http(s) URLs turned into safe anchors. Everything else is a text node. */
export function linkify(text: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    const start = m.index ?? 0;
    const url = m[0].replace(/[.,;:!?)\]}]+$/, '');
    if (!url) continue;
    if (start > last) frag.append(text.slice(last, start));
    frag.append(safeLink(url) ?? url);
    last = start + url.length;
  }
  if (last < text.length) frag.append(text.slice(last));
  return frag;
}
