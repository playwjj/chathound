import { createHmac, timingSafeEqual } from 'node:crypto';
import { CommerceError, type Connector, type Fetch, type NormalizedOrder, type NormalizedProduct, type StockLevel } from './connectors.js';

/**
 * CatalogHound (the product library in the same self-hosted stack) as a data
 * source: published product versions with prices and stock feed the knowledge
 * base; its orders (all channels it syncs) feed the customer sidebar and the
 * AI order tools. Read-only. Token permissions: catalog.read, inventory.read,
 * orders.read, customers.read (+ webhooks.manage to register webhooks).
 */
const TOPICS = ['order.created', 'order.updated', 'product.published', 'product.archived', 'product.restored', 'price.changed', 'inventory.changed'];

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]!);
      }
    }),
  );
  return out;
}

export class CatalogHoundConnector implements Connector {
  private readonly base: string;
  warnings: string[] = [];
  /** Set by registerWebhooks: the signing secret CatalogHound returned, to be stored with the credentials. */
  newCredentials: Record<string, string> | null = null;

  constructor(
    baseUrl: string,
    private readonly creds: { apiToken?: string; webhookSecret?: string; webhookId?: string },
    private readonly fetchFn: Fetch,
  ) {
    this.base = baseUrl.replace(/\/+$/, '');
  }

  private async call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${this.base}/v1${path}`, {
        method,
        headers: { authorization: `Bearer ${this.creds.apiToken ?? ''}`, accept: 'application/json', ...(body !== undefined && { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      throw new CommerceError(`Cannot reach CatalogHound: ${e instanceof Error ? e.message : e}`);
    }
    const data = (await res.json().catch(() => null)) as any;
    if (res.status === 401) throw new CommerceError('CatalogHound refused the API token', 401);
    if (res.status === 403) {
      const missing = data?.error?.details?.missing;
      throw new CommerceError(`The CatalogHound token lacks permission${missing ? `: ${[].concat(missing).join(', ')}` : ''}`, 403);
    }
    if (res.status === 404) throw new CommerceError('Not found in CatalogHound', 404);
    if (!res.ok) throw new CommerceError(`CatalogHound: ${data?.error?.message ?? `HTTP ${res.status}`}`, res.status);
    return data as T;
  }

  async test() {
    const me = await this.call<{ name?: string; permissions?: string[] }>('GET', '/auth/me');
    const perms = me.permissions ?? [];
    const need = ['catalog.read', 'inventory.read', 'orders.read', 'customers.read'];
    const missing = perms.includes('*') ? [] : need.filter((p) => !perms.includes(p));
    if (missing.length) throw new CommerceError(`The CatalogHound token lacks: ${missing.join(', ')}`, 403);
    return { shopName: 'CatalogHound' };
  }

  toOrder = (o: any): NormalizedOrder => {
    const fulfillments: any[] = o.fulfillments ?? [];
    return {
      externalId: String(o.id),
      number: o.name ?? String(o.id),
      email: o.email ?? o.customer?.email ?? null,
      customerName: o.customerName ?? o.customer?.displayName ?? null,
      customerExternalId: o.customerId ?? o.customer?.id ?? null,
      status: o.cancelledAt ? 'cancelled' : o.fulfillmentStatus === 'fulfilled' ? 'fulfilled' : 'open',
      financialStatus: o.financialStatus ?? null,
      fulfillmentStatus: o.fulfillmentStatus ?? null,
      currency: o.currency ?? null,
      total: o.totalPrice ?? null,
      lineItems: (o.lineItems ?? []).map((l: any) => ({ title: l.title ?? '', sku: l.sku ?? null, quantity: Number(l.quantity ?? 0), price: l.price ?? null })),
      shippingAddress: o.shippingAddress
        ? {
            name: o.shippingAddress.name ?? ([o.shippingAddress.firstName, o.shippingAddress.lastName].filter(Boolean).join(' ') || null),
            address1: o.shippingAddress.address1 ?? null,
            address2: o.shippingAddress.address2 ?? null,
            city: o.shippingAddress.city ?? null,
            province: o.shippingAddress.province ?? null,
            zip: o.shippingAddress.zip ?? null,
            country: o.shippingAddress.countryCodeV2 ?? o.shippingAddress.country ?? null,
          }
        : null,
      tracking: fulfillments
        .filter((f) => f.trackingNumber || f.trackingUrl)
        .map((f) => ({ carrier: f.trackingCompany ?? null, number: f.trackingNumber ?? null, url: f.trackingUrl ?? null, status: f.status ?? null })),
      // Agents open the order in CatalogHound, which links on to the store.
      adminUrl: `${this.base}/orders/${o.id}`,
      placedAt: o.placedAt ?? null,
      updatedAt: o.channelUpdatedAt ?? o.updatedAt ?? null,
    };
  };

  private async detail(id: string) {
    return this.toOrder(await this.call('GET', `/orders/${encodeURIComponent(id)}`));
  }

  async ordersByEmail(email: string, limit = 20) {
    const page = await this.call<{ data: any[] }>('GET', `/orders?q=${encodeURIComponent(email)}&pageSize=${Math.min(limit, 50)}`);
    const mine = page.data.filter((o) => String(o.email ?? '').toLowerCase() === email.toLowerCase());
    return pool(mine, 4, (o) => this.detail(o.id));
  }

  async orderByNumber(number: string) {
    const n = number.trim().replace(/^#/, '');
    if (!n) return null;
    const page = await this.call<{ data: any[] }>('GET', `/orders?q=${encodeURIComponent(n)}&pageSize=20`);
    const hit = page.data.find((o) => String(o.name ?? '').replace(/^#/, '') === n);
    return hit ? this.detail(hit.id) : null;
  }

  /**
   * CatalogHound lists orders newest first by placed date: walk back to `since`.
   * Later changes to older orders arrive by webhook.
   */
  async ordersUpdatedSince(since: Date, cursor: string | null) {
    const page = Number(cursor ?? 1);
    const res = await this.call<{ data: any[]; total: number }>('GET', `/orders?page=${page}&pageSize=50`);
    const recent = res.data.filter((o) => !o.placedAt || new Date(o.placedAt) >= since || (o.updatedAt && new Date(o.updatedAt) >= since));
    const orders = await pool(recent, 4, (o) => this.detail(o.id));
    const reachedOld = res.data.some((o) => o.placedAt && new Date(o.placedAt) < since);
    return { orders, next: !reachedOld && res.data.length === 50 ? String(page + 1) : null };
  }

  async products(cursor: string | null) {
    const page = Number(cursor ?? 1);
    const res = await this.call<{ data: any[] }>('GET', `/products?status=published&withPrices=true&page=${page}&pageSize=50`);
    const products = await pool(res.data, 4, async (p): Promise<NormalizedProduct | null> => {
      let snap: any;
      try {
        snap = await this.call('GET', `/products/${p.id}/published`);
      } catch (e) {
        if (e instanceof CommerceError && e.status === 404) return null; // not published
        throw e;
      }
      const prices = new Map<string, string>(((p.prices ?? []) as any[]).filter((x) => x.amount !== null).map((x) => [x.sku, `${x.amount} ${x.currency}`]));
      const variants = await pool((snap.variants ?? []) as any[], 4, async (v) => {
        let available: number | null = null;
        try {
          available = Number((await this.call('GET', `/inventory/skus/${encodeURIComponent(v.sku)}`)).totals?.available ?? null);
        } catch {
          available = null;
        }
        const opts = Object.values(v.optionValues ?? {}).join(' / ');
        return { title: v.title ?? (opts || v.sku), sku: v.sku, price: prices.get(v.sku) ?? null, inventory: Number.isFinite(available) ? available : null };
      });
      const attrs = Object.entries(snap.attributes ?? {})
        .filter(([, v]) => v !== null && v !== '' && (typeof v !== 'object' || Array.isArray(v)))
        .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`);
      const text = String(snap.description ?? '').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ').trim();
      return {
        externalId: String(p.id),
        title: snap.name ?? p.name,
        description: [text, attrs.length ? `Specifications:\n${attrs.map((a) => `- ${a}`).join('\n')}` : ''].filter(Boolean).join('\n\n'),
        url: null,
        vendor: snap.brand ?? null,
        type: snap.category?.name ?? null,
        variants,
      };
    });
    return { products: products.filter((x): x is NormalizedProduct => !!x), next: res.data.length === 50 ? String(page + 1) : null };
  }

  /** Parse one /inventory/skus response; incoming/ETA fields vary by version, read them tolerantly. */
  private stockLevel(sku: string, title: string | null, inv: any): StockLevel {
    const t = inv?.totals ?? {};
    const num = (v: unknown) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
    const etaRaw = inv?.eta ?? inv?.expectedAt ?? inv?.expectedArrival ?? inv?.nextArrivalAt ?? t.eta ?? null;
    const eta = typeof etaRaw === 'string' && !Number.isNaN(Date.parse(etaRaw)) ? new Date(etaRaw).toISOString().slice(0, 10) : null;
    return {
      sku,
      title,
      available: num(t.available),
      onHand: num(t.onHand),
      incoming: num(t.incoming ?? inv?.incoming),
      eta,
    };
  }

  /**
   * Live stock for the AI tool: exact SKU first, else search published
   * products by name and read each variant's current inventory. Read-only;
   * a miss returns [] so the AI can say so honestly instead of guessing.
   */
  async stock(query: string): Promise<StockLevel[]> {
    const q = query.trim().slice(0, 120);
    if (!q) return [];
    try {
      const inv = await this.call('GET', `/inventory/skus/${encodeURIComponent(q)}`);
      return [this.stockLevel(inv.sku ?? q, null, inv)];
    } catch (e) {
      if (!(e instanceof CommerceError && e.status === 404)) throw e;
    }
    const page = await this.call<{ data: any[] }>('GET', `/products?q=${encodeURIComponent(q)}&status=published&pageSize=5`);
    const out: StockLevel[] = [];
    for (const prod of page.data.slice(0, 3)) {
      let snap: any;
      try {
        snap = await this.call('GET', `/products/${prod.id}/published`);
      } catch (e) {
        if (e instanceof CommerceError && e.status === 404) continue;
        throw e;
      }
      for (const v of (snap.variants ?? []).slice(0, 10)) {
        if (!v.sku) continue;
        const opts = Object.values(v.optionValues ?? {}).join(' / ');
        const title = [snap.name ?? prod.name, v.title ?? opts].filter(Boolean).join(' — ');
        try {
          out.push(this.stockLevel(v.sku, title || null, await this.call('GET', `/inventory/skus/${encodeURIComponent(v.sku)}`)));
        } catch (e) {
          if (!(e instanceof CommerceError && e.status === 404)) throw e;
          out.push({ sku: v.sku, title: title || null, available: null, onHand: null, incoming: null, eta: null });
        }
        if (out.length >= 10) return out;
      }
    }
    return out;
  }

  /** Creates (or reuses) a CatalogHound webhook subscription; its signing secret is kept with our credentials. */
  async registerWebhooks(callbackUrl: string) {
    const subs = await this.call<any[]>('GET', '/webhook-subscriptions');
    const existing = subs.find((s) => s.url === callbackUrl);
    if (existing && this.creds.webhookSecret) return [`subscription ${existing.id} (already registered)`];
    if (existing) {
      // We lost the secret (credentials re-entered): rotate to get a new one.
      const r = await this.call<any>('POST', `/webhook-subscriptions/${existing.id}/rotate-secret`);
      this.newCredentials = { webhookSecret: r.secret, webhookId: existing.id };
      return [`subscription ${existing.id} (secret rotated)`];
    }
    const r = await this.call<any>('POST', '/webhook-subscriptions', { name: 'ChatHound', url: callbackUrl, topics: TOPICS });
    this.newCredentials = { webhookSecret: r.secret, webhookId: r.id };
    return [`subscription ${r.id} registered (${TOPICS.join(', ')})`];
  }

  /** x-cataloghound-signature: t=<ts>,v1=<hex HMAC-SHA256(secret, "<ts>.<body>")>. */
  verifyWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>) {
    const topic = headers['x-cataloghound-topic'];
    const sig = headers['x-cataloghound-signature'];
    const secret = this.creds.webhookSecret;
    if (typeof topic !== 'string' || typeof sig !== 'string' || !secret) return null;
    const m = /t=(\d+),v1=([0-9a-f]+)/.exec(sig);
    if (!m) return null;
    if (Math.abs(Date.now() / 1000 - Number(m[1])) > 3600) return null; // stale or replayed
    const expected = createHmac('sha256', secret).update(`${m[1]}.${raw.toString('utf8')}`).digest();
    const given = Buffer.from(m[2]!, 'hex');
    return given.length === expected.length && timingSafeEqual(given, expected) ? topic : null;
  }

  webhookOrder(body: any) {
    const o = body?.data;
    return o?.id && Array.isArray(o.lineItems) ? this.toOrder(o) : null;
  }
}
