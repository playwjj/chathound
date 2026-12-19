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

export function safeLink(url: string, label?: string, base?: string): HTMLAnchorElement | null {
  try {
    const u = base ? new URL(url, base) : new URL(url);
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

const ALLOWED_TAGS = new Set(['P', 'BR', 'STRONG', 'EM', 'CODE', 'PRE', 'UL', 'OL', 'LI', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'HR', 'A', 'IMG']);

/**
 * Article HTML from the server is already escaped Markdown; the widget runs
 * inside store pages, so it is filtered again: allowed tags only, no
 * attributes except safe href/src/alt, links open in a new tab.
 */
/** `base`: absolute URL that relative links resolve against (the article's help center page). */
export function sanitizedFragment(html: string, base?: string): DocumentFragment {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const clean = (node: Node, into: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE) {
        into.appendChild(document.createTextNode(child.textContent ?? ''));
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      const el = child as Element;
      if (!ALLOWED_TAGS.has(el.tagName)) {
        clean(el, into);
        continue;
      }
      let out: HTMLElement;
      if (el.tagName === 'A') {
        out = safeLink(el.getAttribute('href') ?? '', '', base) ?? document.createElement('span');
      } else if (el.tagName === 'IMG') {
        const src = el.getAttribute('src') ?? '';
        if (!/^https:\/\//i.test(src)) continue;
        out = h('img', { src, alt: el.getAttribute('alt') ?? '', loading: 'lazy' });
      } else {
        out = document.createElement(el.tagName.toLowerCase());
      }
      clean(el, out);
      into.appendChild(out);
    }
  };
  const frag = document.createDocumentFragment();
  clean(doc.body, frag);
  return frag;
}
