export interface WidgetConfig {
  storeName: string;
  color: string;
  position: 'right' | 'left';
  greeting: string;
  requireEmail: boolean;
  offlineMode: 'message' | 'hide';
  online: boolean;
}

export interface ChatMessage {
  id: string;
  from: 'visitor' | 'agent' | 'bot';
  name: string | null;
  text: string;
  attachments: string[];
  createdAt: string;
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
