import { Api, ApiError, storage, type Attachment, type ChatMessage, type HelpArticle, type HelpArticleFull, type MessagesResponse, type WidgetConfig, type ContactField } from './api';
import { greetingFor } from '../../api/src/widget/greeting-rules';
import { h, icon, linkify, sanitizedFragment } from './dom';
import { isZh, strings } from './i18n';
import { css } from './styles';

const SVG_CHAT =
  '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 3C6.5 3 2 6.9 2 11.6c0 2.6 1.4 5 3.7 6.5L5 21.5l4.1-2.2c.9.2 1.9.3 2.9.3 5.5 0 10-3.9 10-8.6S17.5 3 12 3z"/></svg>';
const SVG_CLOSE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const SVG_CLIP =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21.4 11.1l-9.2 9.2a6 6 0 01-8.5-8.5l9.2-9.2a4 4 0 015.7 5.7l-9.2 9.2a2 2 0 01-2.8-2.8l8.5-8.5"/></svg>';
const SVG_SEND = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M3.4 20.4l17.4-7.5a1 1 0 000-1.8L3.4 3.6a.9.9 0 00-1.3 1l1.6 6.4 9.3 1-9.3 1-1.6 6.4a.9.9 0 001.3 1z"/></svg>';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const POLL_OPEN = 5_000;
const POLL_CLOSED = 30_000;
const SSE_RETRY = 60_000;

export interface Identity {
  name?: string;
  email?: string;
  /** Signed by the store page: HMAC-SHA256 of "<lowercased email>:<expires>" with the channel's identity secret. */
  identifierHash?: string;
  expires?: number;
  /** Customer attributes the store marked visitor-editable. */
  customAttributes?: Record<string, string | number | boolean>;
}

interface Pending {
  text: string;
  el: HTMLElement;
  meta: HTMLElement;
}

/** Readable text color on top of the brand color. */
function textOn(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 170 ? '#111' : '#fff';
}

export class Widget {
  private readonly t = strings();
  private readonly seen = new Set<string>();
  private pending: Pending[] = [];
  private isOpen = false;
  private seenAt = 0;
  private unread = 0;
  private lastRead: number;
  private newest = 0;
  private identity: Identity;
  private sessionP: Promise<void> | null = null;
  private live = false;
  private es: EventSource | null = null;
  private sseOk = false;
  private sseFailed = false;
  private pollT: ReturnType<typeof setTimeout> | undefined;
  private retryT: ReturnType<typeof setTimeout> | undefined;
  private blockedSend = false;

  private shadow!: ShadowRoot;
  private root!: HTMLElement;
  private launcher!: HTMLButtonElement;
  private badge!: HTMLElement;
  private panel!: HTMLElement;
  private list!: HTMLElement;
  private greetEl: HTMLElement | null = null;
  private input!: HTMLTextAreaElement;
  private toggle!: HTMLButtonElement;
  private fields!: HTMLElement;
  private note!: HTMLElement;
  private nameIn!: HTMLInputElement;
  private emailIn!: HTMLInputElement;
  private extraIn: Array<{ el: HTMLElement; read: () => string | number | boolean | undefined }> = [];

  constructor(
    private readonly cfg: WidgetConfig,
    private readonly api: Api,
    private readonly key: string,
  ) {
    this.lastRead = Number(storage.get(this.k('read'))) || 0;
    let id: Identity = {};
    try {
      id = JSON.parse(storage.get(this.k('id')) || '{}') || {};
    } catch {
      /* ignore */
    }
    this.identity = id;
  }

  private k(suffix: string): string {
    return `chathound:${this.key}:${suffix}`;
  }

  // ---------------------------------------------------------------- UI

  mount(): void {
    const { t, cfg } = this;
    const host = h('div', { id: 'chathound-widget' });
    this.shadow = host.attachShadow({ mode: 'open' });
    const color = /^#[0-9a-f]{6}$/i.test(cfg.color) ? cfg.color : '#2563eb';

    this.root = h('div', { class: 'r' + (cfg.position === 'left' ? ' left' : '') });
    this.root.style.setProperty('--b', color);
    this.root.style.setProperty('--bt', textOn(color));

    // Launcher
    this.badge = h('span', { class: 'bd', 'aria-hidden': 'true' });
    this.badge.hidden = true;
    this.launcher = h('button', { class: 'l', type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': t.open }, icon(SVG_CHAT), this.badge);
    this.launcher.onclick = () => (this.isOpen ? this.close() : this.open());

    // Header
    const closeBtn = h('button', { class: 'x', type: 'button', 'aria-label': t.close }, icon(SVG_CLOSE));
    closeBtn.onclick = () => this.close();
    const header = h(
      'div',
      { class: 'hd' },
      h('div', { class: 'ti' }, h('h2', { id: 'ch-title' }, cfg.storeName), h('div', { class: 'st' + (cfg.online ? ' on' : '') }, h('span', { class: 'dt' }), cfg.online ? t.online : t.offline)),
      closeBtn,
    );

    // Messages
    this.list = h('div', { class: 'ls', role: 'log', 'aria-live': 'polite' });
    const greeting = greetingFor(cfg.greetingRules, location.pathname, cfg.greeting);
    if (greeting) {
      this.greetEl = this.bubble('bot', null, greeting);
      this.list.append(this.greetEl);
    }

    // Email form
    this.toggle = h('button', { class: 'lk', type: 'button', 'aria-expanded': 'false', 'aria-controls': 'ch-f' });
    this.toggle.onclick = () => this.showForm(this.fields.hidden);
    this.note = h('p', { class: 'nt' });
    this.nameIn = h('input', { type: 'text', autocomplete: 'name', maxlength: '120', placeholder: t.name, 'aria-label': t.name });
    this.emailIn = h('input', { type: 'email', autocomplete: 'email', maxlength: '200', placeholder: t.email, 'aria-label': t.email, required: '' });
    this.nameIn.value = this.identity.name || '';
    this.emailIn.value = this.identity.email || '';
    this.extraIn = (cfg.contactFields ?? []).map((f) => this.fieldInput(f));
    this.fields = h('form', { class: 'fs', id: 'ch-f', novalidate: '' }, this.note, this.nameIn, this.emailIn, ...this.extraIn.map((x) => x.el), h('button', { class: 'btn', type: 'submit' }, t.save));
    this.fields.onsubmit = (e) => {
      e.preventDefault();
      this.saveForm();
    };
    this.fields.hidden = true;
    const form = h('div', { class: 'f' }, this.toggle, this.fields);
    if (cfg.returnRequests !== false) {
      const ret = h('button', { class: 'lk ret', type: 'button' }, t.returnLink);
      ret.onclick = () => this.openReturn();
      this.fields.before(ret);
    }
    this.formEl = form;
    this.renderToggle();

    // Composer
    this.input = h('textarea', { rows: '1', maxlength: '5000', placeholder: t.placeholder, 'aria-label': t.placeholder });
    this.input.oninput = () => this.autosize();
    this.input.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        this.submit();
      }
    };
    const sendBtn = h('button', { class: 'btn sd', type: 'button', 'aria-label': t.send }, icon(SVG_SEND));
    sendBtn.onclick = () => this.submit();
    const fileIn = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,image/heic,application/pdf', hidden: '' }) as HTMLInputElement;
    fileIn.onchange = () => {
      for (const f of Array.from(fileIn.files ?? [])) void this.stage(f);
      fileIn.value = '';
    };
    const clipBtn = h('button', { class: 'ab', type: 'button', 'aria-label': t.attach, title: t.attach }, icon(SVG_CLIP));
    clipBtn.onclick = () => fileIn.click();
    this.chips = h('div', { class: 'chips' });
    const composer = h('div', { class: 'c' }, clipBtn, fileIn, this.input, sendBtn);
    this.composerEl = composer;

    this.helpEl = h('div', { class: 'hp' });
    this.helpEl.hidden = true;
    this.input.addEventListener('input', () => {
      clearTimeout(this.helpT);
      this.helpT = setTimeout(() => void this.suggest(this.input.value), 450);
    });

    this.panel = h('div', { class: 'p', role: 'dialog', 'aria-labelledby': 'ch-title' }, header, this.list, this.helpEl, form, this.chips, composer);
    this.panel.hidden = true;
    this.panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.close();
      }
    });

    this.root.append(this.panel, this.launcher);
    this.shadow.append(h('style', null, css), this.root);
    document.body.append(host);

    // Returning visitor: resume the thread in the background so the unread badge works.
    if (this.api.token) this.session().then(() => this.goLive(), () => {});
  }

  private chips!: HTMLElement;
  private formEl!: HTMLElement;
  private composerEl!: HTMLElement;
  private returnEl: HTMLElement | null = null;

  /** Chat parts hidden while the return form or an article is shown. */
  private chatParts(): HTMLElement[] {
    return [this.list, this.helpEl, this.formEl, this.chips, this.composerEl];
  }

  // ---------------------------------------------------------------- self-service

  private helpEl!: HTMLElement;
  private helpT: ReturnType<typeof setTimeout> | undefined;
  private helpQ = '';
  private helpLoaded = false;
  private articleEl: HTMLElement | null = null;
  private helpShown = false;

  private showHelp(show: boolean): void {
    this.helpShown = show;
    if (!this.returnEl && !this.articleEl) this.helpEl.hidden = !show;
  }

  /** Suggestions only before the visitor has a conversation: once chatting, people answer. */
  private helpWanted(): boolean {
    return !!this.cfg.articles && this.seen.size === 0 && this.pending.length === 0;
  }

  private threadLoaded = false;

  private syncHelp(): void {
    // A returning visitor may already have a chat: wait for the thread before suggesting.
    if (this.api.token && !this.threadLoaded) return;
    if (!this.helpWanted()) {
      this.showHelp(false);
      return;
    }
    if (!this.helpLoaded) {
      this.helpLoaded = true;
      void this.suggest('');
    }
  }

  private async suggest(text: string): Promise<void> {
    if (!this.helpWanted()) return;
    const q = text.trim().slice(0, 300);
    // Search once the visitor has written a few words; before that, the most read articles.
    const query = q.length >= 4 ? q : '';
    if (query === this.helpQ && this.helpEl.childElementCount) return;
    this.helpQ = query;
    try {
      const params = new URLSearchParams({ ...(query && { q: query }), ...(navigator.language && { lang: navigator.language }) }).toString();
      const r = await this.api.req<{ articles: HelpArticle[] }>('GET', '/articles' + (params ? `?${params}` : ''));
      if (this.helpQ !== query || !this.helpWanted()) return;
      this.renderHelp(r.articles || [], !!query);
    } catch {
      this.showHelp(false);
    }
  }

  private renderHelp(articles: HelpArticle[], searched: boolean): void {
    const t = this.t;
    if (!articles.length && !searched) {
      this.showHelp(false);
      return;
    }
    const items = articles.map((a) => {
      const b = h('button', { type: 'button' }, a.title, a.excerpt ? h('small', null, a.excerpt) : null);
      b.onclick = () => void this.openArticle(a.id);
      return h('li', null, b);
    });
    this.helpEl.replaceChildren(h('h3', null, searched ? t.helpSuggested : t.helpTitle), items.length ? h('ul', null, ...items) : h('p', { class: 'nt' }, t.helpNone));
    this.showHelp(true);
  }

  private closeArticle(): void {
    this.articleEl?.remove();
    this.articleEl = null;
    for (const el of this.chatParts()) el.hidden = false;
    this.helpEl.hidden = !this.helpShown;
  }

  private async openArticle(id: string): Promise<void> {
    const t = this.t;
    let a: HelpArticleFull;
    try {
      a = await this.api.req<HelpArticleFull>('GET', `/articles/${encodeURIComponent(id)}`);
    } catch {
      return;
    }
    this.articleEl?.remove();
    const back = h('button', { class: 'lk', type: 'button' }, `← ${t.back}`);
    back.onclick = () => this.closeArticle();
    const body = h('div', { class: 'bd2' });
    // Relative links in the article point into the help center; with the help center off (no url)
    // they have nowhere to go and stay plain text.
    body.append(sanitizedFragment(a.html, a.url ?? undefined));
    const ask = h('div', { class: 'ask' });
    const yes = h('button', { class: 'btn', type: 'button' }, t.solvedYes);
    const no = h('button', { class: 'btn sec', type: 'button' }, t.solvedNo);
    const vote = (helpful: boolean) => this.api.req('POST', `/articles/${encodeURIComponent(a.id)}/feedback`, { helpful }).catch(() => {});
    yes.onclick = () => {
      void vote(true);
      ask.replaceChildren(h('p', { class: 'nt' }, t.solvedThanks));
    };
    no.onclick = () => {
      void vote(false);
      this.closeArticle();
      this.input.focus();
    };
    ask.append(h('p', { class: 'nt' }, t.solved), h('div', { class: 'row' }, yes, no));
    const full = a.url ? h('a', { href: a.url, target: '_blank', rel: 'noopener noreferrer', class: 'nt' }, t.fullArticle + ' ↗') : null;
    this.articleEl = h('div', { class: 'ar' }, back, h('h3', null, a.title), body, full, ask);
    for (const el of this.chatParts()) el.hidden = true;
    this.composerEl.after(this.articleEl);
    back.focus();
  }

  private closeReturn(): void {
    this.returnEl?.remove();
    this.returnEl = null;
    for (const el of this.chatParts()) el.hidden = false;
    this.helpEl.hidden = !this.helpShown;
  }

  /** "Return or exchange" form: becomes a message in the chat; people approve returns. */
  private openReturn(): void {
    if (this.returnEl) return;
    const t = this.t;
    const field = (label: string, el: HTMLElement) => h('label', null, label, el);
    const order = h('input', { type: 'text', maxlength: '64', autocomplete: 'off' });
    const email = h('input', { type: 'email', maxlength: '200', autocomplete: 'email' });
    email.value = this.identity.email || '';
    const items = h('textarea', { maxlength: '1000' });
    const reason = h('select');
    for (const [value, label] of Object.entries(t.reasons)) reason.append(h('option', { value }, label));
    const want = h('select', null, h('option', { value: 'refund' }, t.refund), h('option', { value: 'exchange' }, t.exchange));
    const details = h('textarea', { maxlength: '2000' });
    const chips = h('div', { class: 'chips' });
    const photos: Array<{ id: string | null }> = [];
    const fileIn = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp,image/heic', multiple: '', hidden: '' }) as HTMLInputElement;
    fileIn.onchange = async () => {
      for (const f of Array.from(fileIn.files ?? []).slice(0, 5 - photos.length)) {
        const entry: { id: string | null } = { id: null };
        const chip = h('span', { class: 'chip' }, `${t.uploading} ${f.name}`);
        chips.append(chip);
        photos.push(entry);
        try {
          if (f.size > 10 * 1024 * 1024) throw new ApiError(400, 'too_big', t.fileTooBig);
          await this.session();
          entry.id = (await this.authed(() => this.api.upload(f))).id;
          chip.textContent = f.name;
        } catch (e) {
          chip.textContent = `${f.name}: ${e instanceof ApiError && e.message ? e.message : t.uploadFailed}`;
          photos.splice(photos.indexOf(entry), 1);
        }
      }
      fileIn.value = '';
    };
    const addPhotos = h('button', { class: 'lk', type: 'button' }, t.photos);
    addPhotos.onclick = () => fileIn.click();
    const msg = h('p', { class: 'nt e' });
    msg.hidden = true;
    const submit = h('button', { class: 'btn', type: 'submit' }, t.submitReturn);
    const cancel = h('button', { class: 'btn sec', type: 'button' }, t.cancel);
    cancel.onclick = () => this.closeReturn();
    const formEl = h(
      'form',
      { class: 'rf', novalidate: '' },
      h('h3', null, t.returnTitle),
      h('p', { class: 'nt' }, t.returnIntro),
      field(t.orderNumber, order),
      field(t.orderEmail, email),
      field(t.items, items),
      field(t.reason, reason),
      field(t.want, want),
      field(t.details, details),
      h('div', null, addPhotos, fileIn, chips),
      msg,
      h('div', { class: 'row' }, cancel, submit),
    );
    formEl.onsubmit = async (e) => {
      e.preventDefault();
      const em = email.value.trim();
      if (!order.value.trim() || !items.value.trim() || !EMAIL_RE.test(em)) {
        msg.textContent = t.fillRequired;
        msg.hidden = false;
        return;
      }
      submit.setAttribute('disabled', '');
      msg.hidden = true;
      try {
        await this.session();
        this.goLive();
        await this.authed(() =>
          this.api.req('POST', '/return-request', {
            orderNumber: order.value.trim(),
            email: em,
            items: items.value.trim(),
            reason: reason.value,
            resolution: want.value,
            ...(details.value.trim() && { note: details.value.trim() }),
            ...(photos.some((p) => p.id) && { attachmentIds: photos.flatMap((p) => (p.id ? [p.id] : [])) }),
          }, true),
        );
        this.identify({ email: em });
        this.closeReturn();
        this.append(this.bubble('bot', null, t.returnSent));
        void this.load();
      } catch (err) {
        msg.textContent = err instanceof ApiError && err.message ? err.message : t.failed;
        msg.hidden = false;
        submit.removeAttribute('disabled');
      }
    };
    for (const el of this.chatParts()) el.hidden = true;
    this.returnEl = formEl;
    this.composerEl.after(formEl);
    order.focus();
  }
  /** Uploaded, waiting to go out with the next message. */
  private staged: Array<{ id: string | null; filename: string; chip: HTMLElement }> = [];

  private async stage(file: File): Promise<void> {
    if (file.size > 10 * 1024 * 1024) {
      this.chips.append(h('span', { class: 'chip' }, this.t.fileTooBig));
      return;
    }
    const label = h('span', null, `${this.t.uploading} ${file.name}`);
    const chip = h('span', { class: 'chip' }, label);
    const entry: { id: string | null; filename: string; chip: HTMLElement } = { id: null, filename: file.name, chip };
    const rm = h('button', { type: 'button', 'aria-label': this.t.remove }, '×');
    rm.onclick = () => {
      chip.remove();
      this.staged = this.staged.filter((x) => x !== entry);
    };
    chip.append(rm);
    this.chips.append(chip);
    this.staged.push(entry);
    try {
      await this.session();
      const a = await this.authed(() => this.api.upload(file));
      entry.id = a.id;
      label.textContent = a.filename;
    } catch (e) {
      label.textContent = `${file.name}: ${e instanceof ApiError && e.message ? e.message : this.t.uploadFailed}`;
      this.staged = this.staged.filter((x) => x !== entry);
    }
  }

  private bubble(from: ChatMessage['from'], name: string | null, text: string, attachments: Array<Attachment | string> = [], createdAt?: string): HTMLElement {
    const wrap = h('div', { class: 'm' + (from === 'visitor' ? ' v' : '') });
    if (from !== 'visitor' && (name || createdAt)) {
      // Bot messages are always marked as AI.
      const label = from === 'bot' ? (isZh() || !name ? this.t.bot : name) : name || this.t.agent;
      wrap.append(h('div', { class: 'who' }, label));
    }
    const bu = h('div', { class: 'bu' });
    if (text) bu.append(linkify(text));
    for (const a of attachments) {
      if (typeof a === 'string') {
        bu.append(h('span', { class: 'at' }, `${this.t.attachment}: ${a}`));
        continue;
      }
      const url = this.api.fileUrl(a.id);
      const link = h('a', { href: url, target: '_blank', rel: 'noopener noreferrer', class: 'fl' });
      if (/^image\/(png|jpeg|gif|webp)$/.test(a.contentType)) link.append(h('img', { class: 'thumb', src: url, alt: a.filename, loading: 'lazy' }));
      else link.append(`📎 ${a.filename}`);
      bu.append(link);
    }
    if (createdAt) {
      const d = new Date(createdAt);
      if (!isNaN(d.getTime())) bu.title = d.toLocaleString();
    }
    wrap.append(bu);
    return wrap;
  }

  private append(el: HTMLElement): void {
    this.list.append(el);
    this.list.scrollTop = this.list.scrollHeight;
  }

  private autosize(): void {
    this.input.style.height = 'auto';
    this.input.style.height = Math.min(Math.max(this.input.scrollHeight + 2, 40), 120) + 'px';
  }

  private updateBadge(): void {
    const n = this.unread;
    this.badge.hidden = n === 0;
    this.badge.textContent = n > 9 ? '9+' : String(n);
    this.launcher.setAttribute('aria-label', this.isOpen ? this.t.close : n ? `${this.t.open} (${n} ${this.t.unread})` : this.t.open);
  }

  private renderToggle(): void {
    const e = this.identity.email;
    this.toggle.textContent = e ? `${this.t.editEmail} ${e}` : this.t.leaveEmail;
  }

  /** An input for a store-defined contact field (customer attribute marked visitor-editable). */
  private fieldInput(f: ContactField): { el: HTMLElement; read: () => string | number | boolean | undefined } {
    const current = this.identity.customAttributes?.[f.key];
    const label = f.label.slice(0, 80);
    if (f.type === 'checkbox') {
      const box = h('input', { type: 'checkbox' }) as HTMLInputElement;
      box.checked = current === true;
      return { el: h('label', { class: 'cb' }, box, label), read: () => box.checked };
    }
    if (f.type === 'list') {
      const sel = h('select', { 'aria-label': label }, h('option', { value: '' }, label), ...f.options.map((o) => h('option', { value: o }, o))) as HTMLSelectElement;
      sel.value = typeof current === 'string' ? current : '';
      return { el: sel, read: () => sel.value || undefined };
    }
    const input = h('input', {
      type: f.type === 'number' ? 'number' : f.type === 'date' ? 'date' : f.type === 'link' ? 'url' : 'text',
      maxlength: '200',
      placeholder: label,
      'aria-label': label,
      ...(f.description ? { title: f.description.slice(0, 200) } : {}),
    }) as HTMLInputElement;
    if (current !== undefined && current !== null) input.value = String(current);
    return {
      el: input,
      read: () => {
        const v = input.value.trim();
        if (!v) return undefined;
        return f.type === 'number' && Number.isFinite(Number(v)) ? Number(v) : v;
      },
    };
  }

  private showForm(show: boolean, note = '', isError = false): void {
    this.fields.hidden = !show;
    this.toggle.setAttribute('aria-expanded', String(show));
    this.note.textContent = note;
    this.note.hidden = !note;
    this.note.className = 'nt' + (isError ? ' e' : '');
  }

  private needEmail(): boolean {
    const { cfg } = this;
    return (cfg.requireEmail || (!cfg.online && cfg.offlineMode === 'message')) && !this.identity.email;
  }

  // ---------------------------------------------------------------- open / close

  /** Single-page stores change the path without reloading: pick the page's greeting again on each open. */
  private syncGreeting(): void {
    const greeting = greetingFor(this.cfg.greetingRules, location.pathname, this.cfg.greeting);
    if (this.greetEl && (this.greetEl.textContent ?? '') === greeting) return;
    const next = greeting ? this.bubble('bot', null, greeting) : null;
    if (this.greetEl && next) this.greetEl.replaceWith(next);
    else if (this.greetEl) this.greetEl.remove();
    else if (next) this.list.prepend(next);
    this.greetEl = next;
  }

  open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.panel.hidden = false;
    this.root.classList.add('open');
    this.launcher.setAttribute('aria-expanded', 'true');
    this.launcher.replaceChildren(icon(SVG_CLOSE));
    if (this.needEmail() && this.fields.hidden) this.showForm(true, this.t.emailFirst);
    this.markRead();
    this.syncHelp();
    this.syncGreeting();
    this.list.scrollTop = this.list.scrollHeight;
    setTimeout(() => this.input.focus(), 0);
    this.session().then(
      () => {
        if (!this.live) return this.goLive();
        if (!this.sseOk) {
          void this.load();
          this.schedulePoll();
        }
      },
      () => {},
    );
  }

  close(): void {
    if (!this.isOpen) return;
    const hadFocus = !!this.shadow.activeElement;
    this.isOpen = false;
    this.panel.hidden = true;
    this.root.classList.remove('open');
    this.launcher.setAttribute('aria-expanded', 'false');
    this.launcher.replaceChildren(icon(SVG_CHAT), this.badge);
    this.updateBadge();
    if (hadFocus) this.launcher.focus();
    if (!this.sseOk) this.schedulePoll();
  }

  private markRead(): void {
    if (this.newest > this.lastRead) {
      this.lastRead = this.newest;
      storage.set(this.k('read'), String(this.lastRead));
    }
    this.unread = 0;
    this.updateBadge();
    // Tell the server the visitor has seen the replies (no email follow-up needed). Throttled.
    if (this.isOpen && this.api.token && Date.now() - this.seenAt > 5000) {
      this.seenAt = Date.now();
      void this.api.req('POST', '/seen', {}, true).catch(() => {});
    }
  }

  // ---------------------------------------------------------------- identity

  identify(p: Identity): void {
    const next: Identity = { ...this.identity };
    if (p && typeof p.name === 'string' && p.name.trim()) next.name = p.name.trim().slice(0, 120);
    if (p && typeof p.email === 'string' && EMAIL_RE.test(p.email.trim())) {
      // A different address than the one the store signed: the signature no longer applies.
      if (next.email && next.email.toLowerCase() !== p.email.trim().toLowerCase()) {
        delete next.identifierHash;
        delete next.expires;
      }
      next.email = p.email.trim();
    }
    if (p && typeof p.identifierHash === 'string' && typeof p.expires === 'number' && next.email) {
      next.identifierHash = p.identifierHash;
      next.expires = p.expires;
    }
    if (p && p.customAttributes && typeof p.customAttributes === 'object') next.customAttributes = { ...next.customAttributes, ...p.customAttributes };
    this.identity = next;
    storage.set(this.k('id'), JSON.stringify(next));
    this.nameIn.value = next.name || '';
    this.emailIn.value = next.email || '';
    this.renderToggle();
    // Without a session yet, the identity is sent once one is created (or with the first message).
    if (this.api.token) this.pushIdentity();
  }

  private pushIdentity(): void {
    const { name, email, identifierHash, expires, customAttributes } = this.identity;
    if (!name && !email && !customAttributes) return;
    const signed = identifierHash && expires && expires * 1000 > Date.now() ? { identifierHash, expires } : {};
    const body = { name, email, ...signed, ...(customAttributes && { customAttributes }) };
    // The store page sets the same identity on every page view: send it once per session.
    const key = JSON.stringify([this.api.token, body]);
    if (storage.get(this.k('pushed')) === key) return;
    this.authed(() => this.api.req('POST', '/identify', body, true))
      .then(() => storage.set(this.k('pushed'), JSON.stringify([this.api.token, body])))
      .catch(() => {});
  }

  private saveForm(): void {
    const email = this.emailIn.value.trim();
    if (!EMAIL_RE.test(email)) {
      this.showForm(true, this.t.invalidEmail, true);
      this.emailIn.focus();
      return;
    }
    const extra: Record<string, string | number | boolean> = {};
    (this.cfg.contactFields ?? []).forEach((f, i) => {
      const v = this.extraIn[i]?.read();
      if (v !== undefined) extra[f.key] = v;
    });
    this.identify({ name: this.nameIn.value, email, ...(Object.keys(extra).length && { customAttributes: extra }) });
    this.showForm(false);
    this.input.focus();
    if (this.blockedSend) {
      this.blockedSend = false;
      this.submit();
    }
  }

  // ---------------------------------------------------------------- session / transport

  private session(fresh = false): Promise<void> {
    if (!this.sessionP || fresh) {
      const old = this.api.token;
      this.sessionP = this.api
        .req<{ visitorToken: string }>('POST', '/session', old && !fresh ? { visitorToken: old } : {})
        .then((r) => {
          this.api.setToken(r.visitorToken);
          if (r.visitorToken !== old) {
            if (old) this.resetThread();
            this.pushIdentity();
            if (this.live) this.connect();
          }
        })
        .catch((e) => {
          this.sessionP = null;
          throw e;
        });
    }
    return this.sessionP;
  }

  /** Run an authenticated request; on 401 start a new session and retry once. */
  private async authed<T>(fn: () => Promise<T>): Promise<T> {
    await this.session();
    const tok = this.api.token;
    try {
      return await fn();
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 401) throw e;
      await (this.api.token === tok ? this.session(true) : this.session());
      return fn();
    }
  }

  private resetThread(): void {
    this.list.replaceChildren(...(this.greetEl ? [this.greetEl] : []));
    this.seen.clear();
    this.pending = [];
    this.unread = 0;
    this.updateBadge();
  }

  private goLive(): void {
    if (this.live) return;
    this.live = true;
    void this.load();
    this.connect();
  }

  private async load(): Promise<void> {
    try {
      const r = await this.authed(() => this.api.req<MessagesResponse>('GET', this.isOpen ? '/messages' : '/messages?seen=0', undefined, true));
      this.ingest(r.messages || []);
      this.renderRating(r.rating);
      this.threadLoaded = true;
      if (this.isOpen) this.syncHelp();
    } catch {
      /* next poll / stream will catch up */
    }
  }

  private rateEl: HTMLElement | null = null;

  /** Five faces under a resolved chat when the store asks for ratings; a comment box after the click. */
  private renderRating(r: MessagesResponse['rating']): void {
    if (!r?.asked) {
      this.rateEl?.remove();
      this.rateEl = null;
      return;
    }
    if (this.rateEl && this.rateEl.dataset.rating === String(r.rating ?? '')) return;
    this.rateEl?.remove();
    const box = h('div', { class: 'rate' });
    box.dataset.rating = String(r.rating ?? '');
    const send = async (rating: number, comment?: string) => {
      try {
        await this.authed(() => this.api.req('POST', '/rate', { rating, ...(comment ? { comment } : {}) }, true));
      } catch {
        return;
      }
      box.dataset.rating = String(rating);
      faces.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', i + 1 === rating));
      if (!box.querySelector('textarea')) {
        const ta = h('textarea', { placeholder: this.t.rateComment, maxlength: '2000' }) as HTMLTextAreaElement;
        const ok = h('button', { type: 'button', class: 'btn' }, this.t.save);
        ok.onclick = () => void send(rating, ta.value.trim()).then(() => box.replaceChildren(h('div', null, this.t.rateThanks)));
        box.append(ta, ok);
      }
    };
    const faces = h('div', { class: 'faces', role: 'radiogroup', 'aria-label': this.t.rateAsk });
    ['😞', '🙁', '😐', '🙂', '😄'].forEach((f, i) => {
      const b = h('button', { type: 'button', 'aria-label': `${i + 1}/5` }, f);
      if (r.rating === i + 1) b.classList.add('on');
      b.onclick = () => void send(i + 1);
      faces.append(b);
    });
    box.append(h('div', null, r.rating ? this.t.rateThanks : this.t.rateAsk), faces);
    this.rateEl = box;
    this.append(box);
  }

  private connect(): void {
    clearTimeout(this.retryT);
    if (this.es) this.es.close();
    this.es = null;
    this.sseOk = false;
    const token = this.api.token;
    if (typeof EventSource === 'undefined' || !token) {
      this.schedulePoll();
      return;
    }
    const es = new EventSource(`${this.api.base}/stream?token=${encodeURIComponent(token)}`);
    this.es = es;
    // The chat was resolved or reopened: refresh (a rating may now be asked). The survey is created
    // right after the status change, so give it a moment.
    es.addEventListener('status', () => setTimeout(() => void this.load(), 1500));
    es.addEventListener('message', (ev) => {
      try {
        this.ingest([JSON.parse((ev as MessageEvent).data)]);
      } catch {
        /* ignore malformed */
      }
    });
    es.onopen = () => {
      this.sseOk = true;
      clearTimeout(this.pollT);
      // Catch up on anything missed while disconnected.
      if (this.sseFailed) void this.load();
    };
    es.onerror = () => {
      es.close();
      if (this.es !== es) return;
      this.es = null;
      this.sseOk = false;
      this.sseFailed = true;
      this.schedulePoll();
      this.retryT = setTimeout(() => this.connect(), SSE_RETRY);
    };
    this.schedulePoll(); // covers the gap until the stream opens
  }

  private schedulePoll(): void {
    clearTimeout(this.pollT);
    if (this.sseOk || !this.live || !this.api.token) return;
    this.pollT = setTimeout(
      async () => {
        if (this.sseOk) return;
        await this.load();
        this.schedulePoll();
      },
      this.isOpen ? POLL_OPEN : POLL_CLOSED,
    );
  }

  private ingest(msgs: ChatMessage[]): void {
    let added = false;
    for (const m of msgs) {
      if (!m || typeof m.id !== 'string' || this.seen.has(m.id)) continue;
      this.seen.add(m.id);
      const ts = Date.parse(m.createdAt) || 0;
      if (ts > this.newest) this.newest = ts;
      if (m.from === 'visitor') {
        // Our own optimistic message echoed back: adopt it instead of rendering twice.
        const i = this.pending.findIndex((p) => p.text === (m.text || '').trim() && p.meta.textContent === this.t.sending);
        if (i >= 0) {
          this.settle(this.pending[i]);
          this.pending.splice(i, 1);
          continue;
        }
      } else if (!this.isOpen && ts > this.lastRead) {
        this.unread++;
      }
      this.append(this.bubble(m.from, m.name, String(m.text ?? ''), Array.isArray(m.attachments) ? m.attachments : [], m.createdAt));
      added = true;
    }
    if (this.isOpen) this.markRead();
    else if (added) this.updateBadge();
    if (added) this.syncHelp();
  }

  // ---------------------------------------------------------------- sending

  private submit(): void {
    const text = this.input.value.trim();
    if (this.staged.some((s) => !s.id)) return; // still uploading
    const files = this.staged.filter((s) => s.id).map((s) => ({ id: s.id!, filename: s.filename }));
    if (!text && !files.length) return;
    if (this.needEmail()) {
      this.blockedSend = true;
      this.showForm(true, this.t.emailFirst);
      this.emailIn.focus();
      return;
    }
    this.input.value = '';
    this.autosize();
    this.staged = [];
    this.chips.replaceChildren();
    clearTimeout(this.helpT);
    this.showHelp(false);
    void this.send(text, files);
  }

  private settle(p: Pending): void {
    p.el.classList.remove('pe');
    p.meta.remove();
  }

  private async send(text: string, files: Array<{ id: string; filename: string }> = []): Promise<void> {
    const el = this.bubble('visitor', null, text, files.map((f) => f.filename));
    const meta = h('div', { class: 'mt' }, this.t.sending);
    el.classList.add('pe');
    el.append(meta);
    this.append(el);
    const p: Pending = { text, el, meta };
    this.pending.push(p);

    try {
      await this.session();
      this.goLive();
      const { name, email } = this.identity;
      const r = await this.authed(() => this.api.req<{ messageId: string }>('POST', '/messages', { text, name, email, ...(files.length && { attachmentIds: files.map((f) => f.id) }) }, true));
      const i = this.pending.indexOf(p);
      if (i < 0) return; // already matched via stream
      this.pending.splice(i, 1);
      if (this.seen.has(r.messageId)) el.remove(); // echoed separately; keep one copy
      else {
        this.seen.add(r.messageId);
        this.settle(p);
      }
    } catch (e) {
      const i = this.pending.indexOf(p);
      if (i >= 0) this.pending.splice(i, 1);
      if (e instanceof ApiError && e.code === 'email_required') {
        el.remove();
        if (!this.input.value) this.input.value = text;
        this.autosize();
        this.blockedSend = true;
        this.showForm(true, e.message || this.t.emailFirst);
        this.emailIn.focus();
        return;
      }
      const msg = e instanceof ApiError && (e.status === 429 || e.status === 400) && e.message ? e.message : this.t.failed;
      const retry = h('button', { class: 'lk', type: 'button' }, this.t.retry);
      retry.onclick = () => {
        el.remove();
        void this.send(text, files);
      };
      meta.className = 'mt e';
      meta.replaceChildren(msg + ' ', retry);
    }
  }
}
