import { CommerceError, type Connector, type Fetch, type NormalizedOrder, type NormalizedProduct } from './connectors.js';

/** A quotation as the sidebar shows it. No total while the merchant is still preparing it. */
export interface Quotation {
  number: string;
  kind: string;
  /** pending | quoted | accepted | declined | expired, or the stage of an accepted one: production | shipped | completed. */
  status: string;
  currency: string | null;
  total: string | null;
  validUntil: string | null;
  createdAt: string | null;
  quotedAt: string | null;
  adminUrl: string | null;
}

/** All QuoteHound learns about a conversation: no subject, no text, no name. */
export interface ConversationReport {
  id: string;
  number: number;
  channel: string;
  email: string;
  startedAt: string;
  url: string;
}

const text = (v: unknown) => (typeof v === 'string' && v ? v : null);

/**
 * QuoteHound (quotations for wholesale, in the same self-hosted stack). Not a
 * shop: it has no orders or products to sync, so quotations never reach the
 * order snapshots, the automation rules or the AI. They are read live for the
 * agent, and QuoteHound is told that a conversation took place.
 */
export class QuoteHoundConnector implements Connector {
  private readonly base: string;

  constructor(
    baseUrl: string,
    private readonly creds: { apiToken?: string },
    private readonly fetchFn: Fetch,
  ) {
    this.base = baseUrl.replace(/\/+$/, '');
  }

  private async call(path: string, body?: unknown): Promise<any> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}/api/chathound${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${this.creds.apiToken ?? ''}`, accept: 'application/json', ...(body !== undefined && { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        // An agent is waiting for the sidebar.
        signal: AbortSignal.timeout(8_000),
      });
    } catch (e) {
      throw new CommerceError(`Cannot reach QuoteHound: ${e instanceof Error ? e.message : e}`);
    }
    if (res.status === 401) throw new CommerceError('QuoteHound refused the token (it must equal CHATHOUND_TOKEN there)', 401);
    if (res.status === 404) throw new CommerceError('This QuoteHound does not support ChatHound yet; it needs version 1.1 or later', 404);
    if (!res.ok) throw new CommerceError(`QuoteHound API error (HTTP ${res.status})`, res.status);
    return res.status === 204 ? null : res.json().catch(() => null);
  }

  async test() {
    const r = await this.call('');
    if (r?.app !== 'quotehound') throw new CommerceError('This address does not answer like QuoteHound');
    return { shopName: text(r.siteName) ?? 'QuoteHound' };
  }

  async quotations(email: string): Promise<Quotation[]> {
    const r = await this.call(`/quotes?email=${encodeURIComponent(email)}`);
    if (!Array.isArray(r?.quotes)) throw new CommerceError('This address does not answer like QuoteHound');
    return (r.quotes as any[]).map((q) => ({
      number: String(q.number),
      kind: String(q.kind),
      status: text(q.stage) ?? String(q.status),
      currency: text(q.currency),
      total: text(q.total),
      validUntil: text(q.validUntil),
      createdAt: text(q.createdAt),
      quotedAt: text(q.quotedAt),
      adminUrl: /^https?:\/\//i.test(q.adminUrl) ? q.adminUrl : null,
    }));
  }

  async report(c: ConversationReport): Promise<void> {
    await this.call('/conversations', c);
  }

  // The periodic sync only checks that the connection still works.
  async ordersUpdatedSince(): Promise<{ orders: NormalizedOrder[]; next: null }> {
    await this.test();
    return { orders: [], next: null };
  }
  async ordersByEmail(): Promise<NormalizedOrder[]> {
    return [];
  }
  async orderByNumber() {
    return null;
  }
  async products(): Promise<{ products: NormalizedProduct[]; next: null }> {
    return { products: [], next: null };
  }
  async registerWebhooks(): Promise<string[]> {
    throw new CommerceError('QuoteHound needs no webhooks');
  }
  verifyWebhook() {
    return null;
  }
  webhookOrder() {
    return null;
  }
}
