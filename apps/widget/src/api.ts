import type { GreetingRule } from '../../api/src/widget/greeting-rules';
export interface WidgetConfig {
  storeName: string;
  color: string;
  position: 'right' | 'left';
  greeting: string;
  /** Page-specific greetings; the first rule matching location.pathname wins. */
  greetingRules?: GreetingRule[];
  requireEmail: boolean;
  offlineMode: 'message' | 'hide';
  returnRequests?: boolean;
  /** Published help articles exist and suggestions are on. */
  articles?: boolean;
  /** Customer attributes visitors may fill in, shown in the contact form. */
  contactFields?: ContactField[];
  online: boolean;
}

export interface ContactField {
  key: string;
  label: string;
  type: 'text' | 'number' | 'date' | 'list' | 'checkbox' | 'link';
  options: string[];
  description: string | null;
}

export interface HelpArticle {
  id: string;
  title: string;
  excerpt: string;
}

export interface HelpArticleFull extends HelpArticle {
  /** Server-rendered, escaped Markdown (re-filtered client-side before use). */
  html: string;
  url: string | null;
}

export interface ChatMessage {
  id: string;
  from: 'visitor' | 'agent' | 'bot';
  name: string | null;
  text: string;
  /** Older servers sent filenames only. */
  attachments: Array<Attachment | string>;
  createdAt: string;
}

export interface Attachment {
  id: string;
  filename: string;
  contentType: string;
}

export interface MessagesResponse {
  conversationId: string | null;
  status?: string;
  messages: ChatMessage[];
  /** The store asks the visitor to rate the (resolved) chat. */
  rating?: { asked: boolean; rating: number | null };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** localStorage with an in-memory fallback (Safari private mode, blocked storage, sandboxed iframes). */
const mem: Record<string, string> = {};
export const storage = {
  get(k: string): string | null {
    try {
      const v = localStorage.getItem(k);
      if (v !== null) return v;
    } catch {
      /* fall through */
    }
    return mem[k] ?? null;
  },
  set(k: string, v: string | null): void {
    if (v === null) delete mem[k];
    else mem[k] = v;
    try {
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    } catch {
      /* memory only */
    }
  },
};

export class Api {
  token: string | null;

  constructor(
    readonly base: string,
    private readonly tokenKey: string,
  ) {
    this.token = storage.get(tokenKey);
  }

  setToken(t: string | null): void {
    this.token = t;
    storage.set(this.tokenKey, t);
  }

  /** Link to a file of the visitor's chat (token in the query: works in <img> and <a>). */
  fileUrl(id: string): string {
    return `${this.base}/attachments/${encodeURIComponent(id)}?token=${encodeURIComponent(this.token ?? '')}`;
  }

  async upload(file: File): Promise<Attachment> {
    const form = new FormData();
    form.append('file', file, file.name);
    const res = await fetch(this.base + '/attachments', { method: 'POST', headers: this.token ? { 'x-visitor-token': this.token } : {}, body: form, credentials: 'omit' });
    let data: any = null;
    try {
      data = await res.json();
    } catch {
      /* empty */
    }
    if (!res.ok) {
      const err = data && data.error;
      throw new ApiError(res.status, (err && err.code) || 'http_' + res.status, (err && err.message) || res.statusText);
    }
    return data as Attachment;
  }

  async req<T>(method: 'GET' | 'POST', path: string, body?: unknown, auth = false): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (auth && this.token) headers['x-visitor-token'] = this.token;
    const res = await fetch(this.base + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'omit',
    });
    let data: any = null;
    try {
      data = await res.json();
    } catch {
      /* empty or non-JSON body */
    }
    if (!res.ok) {
      const err = data && data.error;
      throw new ApiError(res.status, (err && err.code) || 'http_' + res.status, (err && err.message) || res.statusText);
    }
    return data as T;
  }
}
