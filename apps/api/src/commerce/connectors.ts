import { createHmac, timingSafeEqual } from 'node:crypto';
import type { OrderLine, Tracking } from './order-view.js';

/** Platform-neutral order, as stored in order_snapshots. */
export interface NormalizedOrder {
  externalId: string;
  number: string;
  email: string | null;
  customerName: string | null;
  customerExternalId: string | null;
  status: string;
  financialStatus: string | null;
  fulfillmentStatus: string | null;
  currency: string | null;
  total: string | null;
  lineItems: OrderLine[];
  shippingAddress: Record<string, string | null> | null;
  tracking: Tracking[];
  adminUrl: string | null;
  placedAt: string | null;
  updatedAt: string | null;
}

export interface NormalizedProduct {
  externalId: string;
  title: string;
  description: string;
  url: string | null;
  vendor: string | null;
  type: string | null;
  variants: Array<{ title: string; sku: string | null; price: string | null; inventory: number | null }>;
}

/** Live stock for one SKU, as answered to the AI stock tool. */
export interface StockLevel {
  sku: string;
  title: string | null;
  available: number | null;
  onHand: number | null;
  /** Units on order / inbound, when the source tracks purchasing. */
  incoming: number | null;
  /** Expected restock date (ISO), only when the source states one. */
  eta: string | null;
}

export interface Connector {
  /** Non-fatal problems found while talking to the store (shown on the connection). */
  warnings?: string[];
  test(): Promise<{ shopName: string }>;
  ordersByEmail(email: string, limit?: number): Promise<NormalizedOrder[]>;
  orderByNumber(number: string): Promise<NormalizedOrder | null>;
  ordersUpdatedSince(since: Date, cursor: string | null): Promise<{ orders: NormalizedOrder[]; next: string | null }>;
  products(cursor: string | null): Promise<{ products: NormalizedProduct[]; next: string | null }>;
  /** Live stock lookup by SKU or product name (only sources that can answer in real time). */
  stock?(query: string): Promise<StockLevel[]>;
  registerWebhooks(callbackUrl: string): Promise<string[]>;
  /** Topic when the signature is valid, else null. */
  verifyWebhook(rawBody: Buffer, headers: Record<string, string | string[] | undefined>): string | null;
  webhookOrder(body: unknown): NormalizedOrder | null;
  /** Credentials to store after registerWebhooks (e.g. a signing secret the platform issued). */
  newCredentials?: Record<string, string> | null;
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export class CommerceError extends Error {
  constructor(
    message: string,
    readonly status = 0,
  ) {
    super(message);
  }
}

function stripHtml(html: string | null | undefined): string {
  return (html ?? '')
    .replace(/<(br|\/p|\/li|\/h\d)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function hmacOk(raw: Buffer, given: unknown, secret: string): boolean {
  if (typeof given !== 'string' || !secret) return false;
  const expected = createHmac('sha256', secret).update(raw).digest();
  const g = Buffer.from(given, 'base64');
  return g.length === expected.length && timingSafeEqual(g, expected);
}

async function withRetry(fetchFn: Fetch, url: string, init: RequestInit): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    let res: Response;
    try {
      res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(30_000) });
    } catch (e) {
      if (attempt >= 3) throw new CommerceError(`Cannot reach the store: ${e instanceof Error ? e.message : e}`);
      await new Promise((r) => setTimeout(r, 500 * attempt));
      continue;
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      const wait = Number(res.headers.get('retry-after')) * 1000 || 1000 * 2 ** (attempt - 1);
      await new Promise((r) => setTimeout(r, Math.min(wait, 8000)));
      continue;
    }
    return res;
  }
}

// ---------------------------------------------------------------- Shopify
export const SHOPIFY_API_VERSION = '2026-10';

/** Without read_customers (protected customer data) Shopify refuses email/customer/address fields: drop them. */
const ORDER_FIELDS = (pii: boolean) => `
  id legacyResourceId name createdAt updatedAt cancelledAt currencyCode
  displayFinancialStatus displayFulfillmentStatus
  totalPriceSet { shopMoney { amount } }
  ${pii ? 'email customer { id email displayName } shippingAddress { name address1 address2 city province zip country phone }' : ''}
  lineItems(first: 50) { nodes { title sku quantity originalUnitPriceSet { shopMoney { amount } } } }
  fulfillments(first: 10) { status displayStatus trackingInfo(first: 5) { company number url } }
`;

/** Shops whose app lacks customer data access, rechecked hourly (the merchant may add the scope). */
const noCustomerData = new Map<string, number>();
/** Client-credentials tokens (Dev Dashboard apps), refreshed before they expire. */
const tokenCache = new Map<string, { token: string; expiresAt: number }>();

export const MISSING_CUSTOMER_SCOPE =
  'The Shopify app has no access to customer data (read_customers / protected customer data). Orders sync without email and customer, so they are only matched to customers by email search. Add the scope in the app settings and reinstall to fix.';

export class ShopifyConnector implements Connector {
  private readonly domain: string;
  warnings: string[] = [];

  constructor(
    baseUrl: string,
    private readonly creds: { accessToken?: string; clientId?: string; clientSecret?: string; webhookSecret?: string },
    private readonly fetchFn: Fetch,
  ) {
    this.domain = baseUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
  }

  /** A static Admin API token, or one obtained (and renewed) with the app's client credentials. */
  private async token(force = false): Promise<string> {
    if (this.creds.accessToken) return this.creds.accessToken;
    if (!this.creds.clientId || !this.creds.clientSecret) throw new CommerceError('No access token or client credentials configured');
    const key = `${this.domain}|${this.creds.clientId}`;
    const cached = tokenCache.get(key);
    if (!force && cached && cached.expiresAt > Date.now() + 5 * 60_000) return cached.token;
    const res = await withRetry(this.fetchFn, `https://${this.domain}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ client_id: this.creds.clientId, client_secret: this.creds.clientSecret, grant_type: 'client_credentials' }),
    });
    const body = (await res.json().catch(() => null)) as { access_token?: string; expires_in?: number } | null;
    if (!res.ok || !body?.access_token) throw new CommerceError(`Shopify refused the client credentials (HTTP ${res.status})`, res.status === 400 ? 401 : res.status);
    tokenCache.set(key, { token: body.access_token, expiresAt: Date.now() + (body.expires_in ?? 3600) * 1000 });
    return body.access_token;
  }

  private async gql<T = any>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    let res: Response;
    for (let refreshed = false; ; refreshed = true) {
      res = await withRetry(this.fetchFn, `https://${this.domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-shopify-access-token': await this.token(refreshed) },
        body: JSON.stringify({ query, variables }),
      });
      // An expired client-credentials token: get a new one once.
      if (res.status === 401 && !refreshed && !this.creds.accessToken) continue;
      break;
    }
    const data = (await res.json().catch(() => null)) as any;
    if (res.status === 401 || res.status === 403) throw new CommerceError('Shopify refused the access token (check the app credentials and its scopes: read_orders, read_customers, read_products)', res.status);
    if (!res.ok) throw new CommerceError(`Shopify API error (HTTP ${res.status})`, res.status);
    if (data?.errors?.length) throw new CommerceError(`Shopify: ${data.errors.map((e: any) => e.message).join('; ')}`);
    return data.data as T;
  }

  /** Run an order query with customer fields, or without them when the app lacks customer data access. */
  private async orderQuery<T>(run: (pii: boolean) => Promise<T>): Promise<T> {
    const known = noCustomerData.get(this.domain);
    const pii = !(known && known > Date.now());
    if (!pii && !this.warnings.includes(MISSING_CUSTOMER_SCOPE)) this.warnings.push(MISSING_CUSTOMER_SCOPE);
    try {
      const out = await run(pii);
      if (pii) noCustomerData.delete(this.domain);
      return out;
    } catch (e) {
      if (!pii || !/access|denied|protected|customer/i.test((e as Error).message)) throw e;
      noCustomerData.set(this.domain, Date.now() + 3600_000);
      if (!this.warnings.includes(MISSING_CUSTOMER_SCOPE)) this.warnings.push(MISSING_CUSTOMER_SCOPE);
      return run(false);
    }
  }

  toOrder = (o: any): NormalizedOrder => {
    const fin = o.displayFinancialStatus ? String(o.displayFinancialStatus).toLowerCase() : null;
    const ful = o.displayFulfillmentStatus ? String(o.displayFulfillmentStatus).toLowerCase() : null;
    const a = o.shippingAddress;
    return {
      externalId: String(o.id),
      number: o.name,
      email: o.email ?? o.customer?.email ?? null,
      customerName: o.customer?.displayName ?? a?.name ?? null,
      customerExternalId: o.customer?.id ?? null,
      status: o.cancelledAt ? 'cancelled' : ful === 'fulfilled' ? 'fulfilled' : 'open',
      financialStatus: fin,
      fulfillmentStatus: ful,
      currency: o.currencyCode ?? null,
      total: o.totalPriceSet?.shopMoney?.amount ?? null,
      lineItems: (o.lineItems?.nodes ?? []).map((l: any) => ({
        title: l.title ?? '',
        sku: l.sku || null,
        quantity: Number(l.quantity ?? 0),
        price: l.originalUnitPriceSet?.shopMoney?.amount ?? null,
      })),
      shippingAddress: a
        ? { name: a.name ?? null, address1: a.address1 ?? null, address2: a.address2 ?? null, city: a.city ?? null, province: a.province ?? null, zip: a.zip ?? null, country: a.country ?? null }
        : null,
      tracking: (o.fulfillments ?? []).flatMap((f: any) =>
        (f.trackingInfo ?? []).map((t: any) => ({
          carrier: t.company ?? null,
          number: t.number ?? null,
          url: t.url ?? null,
          status: f.displayStatus ? String(f.displayStatus).toLowerCase() : String(f.status ?? '').toLowerCase() || null,
        })),
      ),
      adminUrl: o.legacyResourceId ? `https://${this.domain}/admin/orders/${o.legacyResourceId}` : null,
      placedAt: o.createdAt ?? null,
      updatedAt: o.updatedAt ?? null,
    };
  };

  async test() {
    const d = await this.gql<{ shop: { name: string } }>('{ shop { name } }');
    return { shopName: d.shop.name };
  }

  private async searchOrders(q: string, first: number) {
    const d = await this.orderQuery((pii) =>
      this.gql(`query($q: String!, $n: Int!) { orders(first: $n, query: $q, sortKey: CREATED_AT, reverse: true) { nodes { ${ORDER_FIELDS(pii)} } } }`, { q, n: first }),
    );
    return (d.orders.nodes as any[]).map(this.toOrder);
  }

  async ordersByEmail(email: string, limit = 20) {
    const orders = await this.searchOrders(`email:"${email.replace(/"/g, '')}"`, limit);
    // Without customer data the email field is empty, but Shopify matched it to this email.
    return orders.map((o) => (o.email ? o : { ...o, email }));
  }

  async orderByNumber(number: string) {
    const n = number.replace(/^#/, '').replace(/[^\w-]/g, '');
    if (!n) return null;
    const found = await this.searchOrders(`name:"#${n}" OR name:"${n}"`, 5);
    return found.find((o) => o.number.replace(/^#/, '') === n) ?? null;
  }

  async ordersUpdatedSince(since: Date, cursor: string | null) {
    const d = await this.orderQuery((pii) =>
      this.gql(
        `query($q: String!, $after: String) { orders(first: 50, after: $after, sortKey: UPDATED_AT, query: $q) { pageInfo { hasNextPage endCursor } nodes { ${ORDER_FIELDS(pii)} } } }`,
        { q: `updated_at:>='${since.toISOString()}'`, after: cursor },
      ),
    );
    return { orders: (d.orders.nodes as any[]).map(this.toOrder), next: d.orders.pageInfo.hasNextPage ? d.orders.pageInfo.endCursor : null };
  }

  async products(cursor: string | null) {
    const d = await this.gql(
      `query($after: String) { products(first: 50, after: $after, query: "status:active") { pageInfo { hasNextPage endCursor }
        nodes { id title description vendor productType onlineStoreUrl handle
          variants(first: 30) { nodes { title sku price inventoryQuantity } } } } }`,
      { after: cursor },
    );
    return {
      products: (d.products.nodes as any[]).map((p) => ({
        externalId: String(p.id),
        title: p.title,
        description: stripHtml(p.description),
        url: p.onlineStoreUrl ?? null,
        vendor: p.vendor || null,
        type: p.productType || null,
        variants: (p.variants?.nodes ?? []).map((v: any) => ({ title: v.title, sku: v.sku || null, price: v.price ?? null, inventory: v.inventoryQuantity ?? null })),
      })),
      next: d.products.pageInfo.hasNextPage ? d.products.pageInfo.endCursor : null,
    };
  }

  async registerWebhooks(callbackUrl: string) {
    const out: string[] = [];
    for (const topic of ['ORDERS_CREATE', 'ORDERS_UPDATED']) {
      const d = await this.gql(
        `mutation($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
          webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) { webhookSubscription { id } userErrors { message } } }`,
        { topic, sub: { callbackUrl, format: 'JSON' } },
      );
      const errs = d.webhookSubscriptionCreate.userErrors ?? [];
      if (errs.length && !errs.some((e: any) => /taken|already/i.test(e.message))) throw new CommerceError(`${topic}: ${errs.map((e: any) => e.message).join('; ')}`);
      out.push(`${topic} ${errs.length ? '(already registered)' : 'registered'}`);
    }
    return out;
  }

  verifyWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>) {
    const topic = headers['x-shopify-topic'];
    return typeof topic === 'string' && hmacOk(raw, headers['x-shopify-hmac-sha256'], this.creds.webhookSecret ?? '') ? topic : null;
  }

  /** REST-shaped webhook payload (orders/create, orders/updated). */
  webhookOrder(b: any): NormalizedOrder | null {
    if (!b?.id) return null;
    const a = b.shipping_address;
    const ful = b.fulfillment_status ?? 'unfulfilled';
    return {
      externalId: b.admin_graphql_api_id ?? `gid://shopify/Order/${b.id}`,
      number: b.name ?? `#${b.order_number ?? b.id}`,
      email: b.email ?? b.customer?.email ?? null,
      customerName: [b.customer?.first_name, b.customer?.last_name].filter(Boolean).join(' ') || a?.name || null,
      customerExternalId: b.customer?.admin_graphql_api_id ?? null,
      status: b.cancelled_at ? 'cancelled' : ful === 'fulfilled' ? 'fulfilled' : 'open',
      financialStatus: b.financial_status ?? null,
      fulfillmentStatus: ful,
      currency: b.currency ?? null,
      total: b.total_price ?? null,
      lineItems: (b.line_items ?? []).map((l: any) => ({ title: l.title ?? l.name ?? '', sku: l.sku || null, quantity: Number(l.quantity ?? 0), price: l.price ?? null })),
      shippingAddress: a ? { name: a.name ?? null, address1: a.address1 ?? null, address2: a.address2 ?? null, city: a.city ?? null, province: a.province ?? null, zip: a.zip ?? null, country: a.country ?? null } : null,
      tracking: (b.fulfillments ?? []).flatMap((f: any) =>
        (f.tracking_numbers ?? []).map((n: string, i: number) => ({ carrier: f.tracking_company ?? null, number: n, url: f.tracking_urls?.[i] ?? null, status: f.shipment_status ?? f.status ?? null })),
      ),
      adminUrl: `https://${this.domain}/admin/orders/${b.id}`,
      placedAt: b.created_at ?? null,
      updatedAt: b.updated_at ?? null,
    };
  }
}

// ------------------------------------------------------------ WooCommerce
export class WooConnector implements Connector {
  private readonly base: string;
  private readonly site: string;
  private readonly auth: string;

  constructor(
    baseUrl: string,
    private readonly creds: { consumerKey?: string; consumerSecret?: string; webhookSecret?: string },
    private readonly fetchFn: Fetch,
  ) {
    this.site = baseUrl.replace(/\/+$/, '');
    this.base = `${this.site}/wp-json/wc/v3/`;
    this.auth = Buffer.from(`${creds.consumerKey ?? ''}:${creds.consumerSecret ?? ''}`).toString('base64');
  }

  private async call<T = any>(method: string, path: string, body?: unknown): Promise<{ data: T; headers: Headers }> {
    const res = await withRetry(this.fetchFn, this.base + path, {
      method,
      headers: { authorization: `Basic ${this.auth}`, accept: 'application/json', ...(body !== undefined && { 'content-type': 'application/json' }) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => null)) as any;
    if (res.status === 401 || res.status === 403) throw new CommerceError('WooCommerce refused the API keys (they need Read access)', res.status);
    if (!res.ok) throw new CommerceError(data?.message ? `WooCommerce: ${data.message} (HTTP ${res.status})` : `WooCommerce API error (HTTP ${res.status})`, res.status);
    return { data: data as T, headers: res.headers };
  }

  toOrder = (o: any): NormalizedOrder => {
    const status = String(o.status ?? 'pending');
    const ship = o.shipping ?? {};
    const trackingMeta = (o.meta_data ?? []).find((m: any) => m.key === '_wc_shipment_tracking_items')?.value;
    const tracking: Tracking[] = Array.isArray(trackingMeta)
      ? trackingMeta.map((t: any) => ({
          carrier: t.tracking_provider || t.custom_tracking_provider || null,
          number: t.tracking_number ?? null,
          url: t.custom_tracking_link || null,
          status: null,
        }))
      : [];
    const name = [o.billing?.first_name, o.billing?.last_name].filter(Boolean).join(' ') || null;
    return {
      externalId: String(o.id),
      number: `#${o.number ?? o.id}`,
      email: o.billing?.email || null,
      customerName: name,
      customerExternalId: o.customer_id ? String(o.customer_id) : null,
      status,
      financialStatus: ['processing', 'completed'].includes(status) ? 'paid' : status === 'refunded' ? 'refunded' : 'pending',
      fulfillmentStatus: status === 'completed' ? 'fulfilled' : 'unfulfilled',
      currency: o.currency ?? null,
      total: o.total ?? null,
      lineItems: (o.line_items ?? []).map((l: any) => ({ title: l.name ?? '', sku: l.sku || null, quantity: Number(l.quantity ?? 0), price: l.price !== undefined ? String(l.price) : null })),
      shippingAddress: ship.address_1
        ? {
            name: [ship.first_name, ship.last_name].filter(Boolean).join(' ') || null,
            address1: ship.address_1 ?? null,
            address2: ship.address_2 || null,
            city: ship.city ?? null,
            province: ship.state ?? null,
            zip: ship.postcode ?? null,
            country: ship.country ?? null,
          }
        : null,
      tracking,
      adminUrl: `${this.site}/wp-admin/post.php?post=${o.id}&action=edit`,
      placedAt: o.date_created_gmt ? `${o.date_created_gmt}Z` : null,
      updatedAt: o.date_modified_gmt ? `${o.date_modified_gmt}Z` : null,
    };
  };

  async test() {
    const { data } = await this.call<any>('GET', 'system_status');
    return { shopName: data?.environment?.site_url ?? this.site };
  }

  async ordersByEmail(email: string, limit = 20) {
    const { data } = await this.call<any[]>('GET', `orders?search=${encodeURIComponent(email)}&per_page=${limit}&orderby=date&order=desc`);
    // search matches loosely; keep exact billing email matches only.
    return data.map(this.toOrder).filter((o) => o.email?.toLowerCase() === email.toLowerCase());
  }

  async orderByNumber(number: string) {
    const n = number.replace(/^#/, '').trim();
    if (!/^\d+$/.test(n)) return null;
    try {
      const { data } = await this.call<any>('GET', `orders/${n}`);
      return this.toOrder(data);
    } catch (e) {
      if (e instanceof CommerceError && e.status === 404) return null;
      throw e;
    }
  }

  async ordersUpdatedSince(since: Date, cursor: string | null) {
    const page = Number(cursor ?? 1);
    const after = since.toISOString().replace(/\.\d+Z$/, '');
    const { data } = await this.call<any[]>('GET', `orders?modified_after=${encodeURIComponent(after)}&dates_are_gmt=true&orderby=modified&order=asc&per_page=50&page=${page}`);
    return { orders: data.map(this.toOrder), next: data.length === 50 ? String(page + 1) : null };
  }

  async products(cursor: string | null) {
    const page = Number(cursor ?? 1);
    const { data } = await this.call<any[]>('GET', `products?status=publish&per_page=50&page=${page}`);
    return {
      products: data.map((p) => ({
        externalId: String(p.id),
        title: p.name,
        description: stripHtml(p.description || p.short_description),
        url: p.permalink ?? null,
        vendor: null,
        type: p.categories?.[0]?.name ?? null,
        variants: [{ title: 'Default', sku: p.sku || null, price: p.price ?? null, inventory: p.stock_quantity ?? null }],
      })),
      next: data.length === 50 ? String(page + 1) : null,
    };
  }

  async registerWebhooks(callbackUrl: string) {
    const out: string[] = [];
    const { data: existing } = await this.call<any[]>('GET', 'webhooks?per_page=100');
    for (const topic of ['order.created', 'order.updated']) {
      if (existing.some((w) => w.topic === topic && w.delivery_url === callbackUrl)) {
        out.push(`${topic} (already registered)`);
        continue;
      }
      await this.call('POST', 'webhooks', { name: `ChatHound ${topic}`, topic, delivery_url: callbackUrl, secret: this.creds.webhookSecret, status: 'active' });
      out.push(`${topic} registered`);
    }
    return out;
  }

  verifyWebhook(raw: Buffer, headers: Record<string, string | string[] | undefined>) {
    const topic = headers['x-wc-webhook-topic'];
    return typeof topic === 'string' && hmacOk(raw, headers['x-wc-webhook-signature'], this.creds.webhookSecret ?? '') ? topic : null;
  }

  webhookOrder(b: any) {
    return b?.id ? this.toOrder(b) : null;
  }
}

export const PLATFORMS = ['shopify', 'woocommerce', 'cataloghound', 'quotehound'] as const;
export type Platform = (typeof PLATFORMS)[number];

export function makeConnector(platform: string, baseUrl: string, creds: Record<string, string>, fetchFn: Fetch): Connector {
  if (platform === 'shopify') return new ShopifyConnector(baseUrl, creds, fetchFn);
  if (platform === 'woocommerce') return new WooConnector(baseUrl, creds, fetchFn);
  if (platform === 'cataloghound') return new CatalogHoundConnector(baseUrl, creds, fetchFn);
  if (platform === 'quotehound') return new QuoteHoundConnector(baseUrl, creds, fetchFn);
  throw new CommerceError(`Unsupported platform ${platform}`);
}

import { CatalogHoundConnector } from './cataloghound.js';
import { QuoteHoundConnector } from './quotehound.js';
