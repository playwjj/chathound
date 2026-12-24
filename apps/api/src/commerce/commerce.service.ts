import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { DATABASE, type Database } from '../db/database.js';
import type { CommerceConnectionsTable } from '../db/schema.js';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { external } from '../common/http.js';
import { newId, randomToken } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { maskSecret, SecretBox } from '../common/secrets.js';
import { normaliseEmail } from '../customers/customers.service.js';
import { JobsService, PermanentJobError } from '../jobs/jobs.js';
import { CommerceError, makeConnector, PLATFORMS, type Connector, type NormalizedOrder, type NormalizedProduct, type StockLevel } from './connectors.js';
import { orderView, type OrderView } from './order-view.js';

/** Product sync hands products to the knowledge base (registered by KnowledgeService). */
export type ProductSink = (storeId: string, connectionId: string, products: NormalizedProduct[], done: boolean, seen: Set<string>) => Promise<void>;

const FIRST_SYNC_DAYS = 90;

/**
 * Store connections (Shopify / WooCommerce) and read-only order snapshots.
 * ChatHound never writes to orders; agents get a deep link to the store admin.
 */
@Injectable()
export class CommerceService {
  private readonly logger = new Logger('Commerce');
  productSink: ProductSink | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly box: SecretBox,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
  ) {
    jobs.register({ type: 'commerce.sync_orders', maxAttempts: 3, run: (ctx) => this.syncOrders(ctx.job.payload.connectionId, ctx.job.payload.full === true) });
    jobs.register({ type: 'commerce.customer_orders', maxAttempts: 2, run: (ctx) => this.refreshCustomerOrders(ctx.job.payload.customerId) });
    jobs.register({ type: 'commerce.sync_products', maxAttempts: 3, run: (ctx) => this.syncProducts(ctx.job.payload.connectionId) });
  }

  private creds(c: CommerceConnectionsTable): Record<string, string> {
    return parseJson<Record<string, string>>(this.box.decrypt(c.credentials), {});
  }

  connector(c: CommerceConnectionsTable): Connector {
    return makeConnector(c.platform, c.base_url, this.creds(c), external.fetch);
  }

  view(c: CommerceConnectionsTable) {
    const creds = this.creds(c);
    return {
      id: c.id,
      storeId: c.store_id,
      platform: c.platform,
      name: c.name,
      baseUrl: c.base_url,
      credentials: Object.fromEntries(Object.entries(creds).map(([k, v]) => [k, maskSecret(v)])),
      webhookUrl: `${this.cfg.publicUrl}/v1/inbound/commerce/${c.webhook_key}`,
      status: c.status,
      lastSyncAt: c.last_sync_at,
      lastError: c.last_error,
      createdAt: c.created_at,
    };
  }

  async row(id: string) {
    const c = await this.db.selectFrom('commerce_connections').selectAll().where('id', '=', id).executeTakeFirst();
    if (!c) throw notFound('Connection');
    return c;
  }

  async list(storeId?: string, storeIds?: string[]) {
    let q = this.db.selectFrom('commerce_connections').selectAll().orderBy('created_at');
    if (storeId) q = q.where('store_id', '=', storeId);
    if (storeIds) q = q.where('store_id', 'in', storeIds.length ? storeIds : ['-']);
    return (await q.execute()).map((c) => this.view(c));
  }

  private checkCreds(platform: string, baseUrl: string, creds: Record<string, string>) {
    if (platform === 'shopify') {
      if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(baseUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, ''))) throw invalid('Shopify store address is your-store.myshopify.com');
      if (!creds.accessToken && !(creds.clientId && creds.clientSecret)) {
        throw invalid('Shopify needs an Admin API access token (accessToken), or the app client ID and secret (clientId, clientSecret) to renew tokens automatically');
      }
    } else if (platform === 'cataloghound') {
      if (!/^https?:\/\//.test(baseUrl)) throw invalid('CatalogHound URL starts with https://');
      if (!creds.apiToken?.startsWith('chk_')) throw invalid('CatalogHound needs an API token (chk_…) with catalog.read, inventory.read, orders.read, customers.read');
    } else if (platform === 'quotehound') {
      if (!/^https?:\/\//.test(baseUrl)) throw invalid('QuoteHound URL starts with https://');
      if ((creds.apiToken ?? '').length < 32) throw invalid('QuoteHound needs the token set there as CHATHOUND_TOKEN (at least 32 characters)');
    } else if (platform === 'woocommerce') {
      if (!/^https?:\/\//.test(baseUrl)) throw invalid('WooCommerce site URL starts with https://');
      if (!creds.consumerKey || !creds.consumerSecret) throw invalid('WooCommerce needs consumerKey and consumerSecret (Read access)');
    } else throw invalid(`Platform is one of ${PLATFORMS.join(', ')}`);
  }

  /** Verifies the credentials against the store, then saves (encrypted) and starts the first sync. */
  async create(actor: Actor, storeId: string, dto: { platform: string; name?: string; baseUrl: string; credentials: Record<string, string> }) {
    const store = await this.db.selectFrom('stores').select('id').where('id', '=', storeId).executeTakeFirst();
    if (!store) throw notFound('Store');
    const baseUrl = dto.baseUrl.trim().replace(/\/+$/, '');
    const creds = { ...dto.credentials };
    this.checkCreds(dto.platform, baseUrl, creds);
    // Woo webhooks are signed with a secret we choose; Shopify signs with the app's secret.
    if (dto.platform === 'woocommerce' && !creds.webhookSecret) creds.webhookSecret = randomToken(24);
    let shopName: string;
    try {
      ({ shopName } = await makeConnector(dto.platform, baseUrl, creds, external.fetch).test());
    } catch (e) {
      throw invalid(`Could not connect: ${e instanceof Error ? e.message : e}`);
    }
    const id = newId();
    const now = new Date();
    await this.db
      .insertInto('commerce_connections')
      .values({
        id,
        store_id: storeId,
        platform: dto.platform,
        name: dto.name || shopName,
        base_url: baseUrl,
        credentials: this.box.encrypt(JSON.stringify(creds)),
        webhook_key: randomToken(18),
        status: 'active',
        last_sync_at: null,
        last_error: null,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await this.audit.record(actor, { action: 'commerce.connected', entityType: 'commerce_connection', entityId: id, changes: { platform: dto.platform, baseUrl } });
    await this.jobs.enqueue('commerce.sync_orders', { connectionId: id, full: true }, { dedupeKey: `sync_orders:${id}` });
    await this.jobs.enqueue('commerce.sync_products', { connectionId: id }, { dedupeKey: `sync_products:${id}` });
    return this.view(await this.row(id));
  }

  async update(actor: Actor, id: string, dto: { name?: string; credentials?: Record<string, string>; status?: 'active' | 'paused' }) {
    const c = await this.row(id);
    let creds: Record<string, string> | null = null;
    if (dto.credentials) {
      creds = { ...this.creds(c), ...Object.fromEntries(Object.entries(dto.credentials).filter(([, v]) => v)) };
      this.checkCreds(c.platform, c.base_url, creds);
      try {
        await makeConnector(c.platform, c.base_url, creds, external.fetch).test();
      } catch (e) {
        throw invalid(`Could not connect: ${e instanceof Error ? e.message : e}`);
      }
    }
    await this.db
      .updateTable('commerce_connections')
      .set({
        ...(dto.name && { name: dto.name }),
        ...(dto.status && { status: dto.status }),
        ...(creds && { credentials: this.box.encrypt(JSON.stringify(creds)), last_error: null }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    await this.audit.record(actor, { action: 'commerce.updated', entityType: 'commerce_connection', entityId: id, changes: { ...dto, credentials: dto.credentials ? Object.keys(dto.credentials) : undefined } });
    return this.view(await this.row(id));
  }

  async remove(actor: Actor, id: string) {
    await this.row(id);
    await this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('order_snapshots').where('connection_id', '=', id).execute();
      await trx.deleteFrom('external_mappings').where('connection_id', '=', id).execute();
      await trx.deleteFrom('commerce_connections').where('id', '=', id).execute();
      await this.audit.record(actor, { action: 'commerce.removed', entityType: 'commerce_connection', entityId: id }, trx);
    });
  }

  async registerWebhooks(id: string) {
    const c = await this.row(id);
    try {
      const conn = this.connector(c);
      const results = await conn.registerWebhooks(this.view(c).webhookUrl);
      if (conn.newCredentials) {
        const creds = { ...this.creds(c), ...conn.newCredentials };
        await this.db.updateTable('commerce_connections').set({ credentials: this.box.encrypt(JSON.stringify(creds)), updated_at: new Date() }).where('id', '=', c.id).execute();
      }
      return { results };
    } catch (e) {
      throw invalid(e instanceof Error ? e.message : String(e));
    }
  }

  async triggerSync(id: string, full = false) {
    await this.row(id);
    const jobId = await this.jobs.enqueue('commerce.sync_orders', { connectionId: id, full }, { dedupeKey: `sync_orders:${id}` });
    const productsJobId = await this.jobs.enqueue('commerce.sync_products', { connectionId: id }, { dedupeKey: `sync_products:${id}` });
    return { jobId, productsJobId };
  }

  // ---------- snapshots ----------
  /** Insert or update one order snapshot; links it to the customer with the same email. */
  async upsertOrder(c: CommerceConnectionsTable, o: NormalizedOrder): Promise<string> {
    const email = normaliseEmail(o.email);
    let customerId: string | null = null;
    if (o.customerExternalId) {
      const m = await this.db
        .selectFrom('external_mappings')
        .select('local_id')
        .where('connection_id', '=', c.id)
        .where('entity_type', '=', 'customer')
        .where('external_id', '=', o.customerExternalId)
        .executeTakeFirst();
      customerId = m?.local_id ?? null;
    }
    if (!customerId && email) {
      const cust = await this.db.selectFrom('customers').select('id').where('store_id', '=', c.store_id).where('email', '=', email).executeTakeFirst();
      customerId = cust?.id ?? null;
      if (customerId && o.customerExternalId) {
        await this.db
          .insertInto('external_mappings')
          .values({ id: newId(), connection_id: c.id, entity_type: 'customer', external_id: o.customerExternalId, local_id: customerId, created_at: new Date() })
          .onDuplicateKeyUpdate({ local_id: customerId })
          .execute();
      }
    }
    const values = {
      store_id: c.store_id,
      connection_id: c.id,
      customer_id: customerId,
      external_id: o.externalId,
      order_number: o.number.slice(0, 64),
      email,
      status: o.status.slice(0, 32),
      financial_status: o.financialStatus?.slice(0, 32) ?? null,
      fulfillment_status: o.fulfillmentStatus?.slice(0, 32) ?? null,
      currency: o.currency,
      total: o.total,
      line_items: JSON.stringify(o.lineItems),
      shipping_address: o.shippingAddress ? JSON.stringify(o.shippingAddress) : null,
      tracking: JSON.stringify(o.tracking),
      admin_url: o.adminUrl,
      placed_at: o.placedAt ? new Date(o.placedAt) : null,
      remote_updated_at: o.updatedAt ? new Date(o.updatedAt) : null,
      synced_at: new Date(),
    };
    const id = newId();
    await this.db
      .insertInto('order_snapshots')
      .values({ id, ...values })
      // A payload without customer data (missing scope) must not erase a link made earlier by email search.
      .onDuplicateKeyUpdate({
        ...values,
        email: sql<string | null>`COALESCE(VALUES(email), email)`,
        customer_id: sql<string | null>`COALESCE(VALUES(customer_id), customer_id)`,
        shipping_address: sql<string | null>`COALESCE(VALUES(shipping_address), shipping_address)`,
      })
      .execute();
    const row = await this.db.selectFrom('order_snapshots').select('id').where('connection_id', '=', c.id).where('external_id', '=', o.externalId).executeTakeFirstOrThrow();
    return row.id;
  }

  /** Job: pull orders changed since the last sync (or the last 90 days). */
  async syncOrders(connectionId: string, full: boolean) {
    const c = await this.row(connectionId);
    if (c.status !== 'active') return { skipped: 'paused' };
    const startedAt = new Date();
    const since = full || !c.last_sync_at ? new Date(Date.now() - FIRST_SYNC_DAYS * 86400_000) : new Date(c.last_sync_at.getTime() - 5 * 60_000);
    const conn = this.connector(c);
    let cursor: string | null = null;
    let count = 0;
    try {
      do {
        const page = await conn.ordersUpdatedSince(since, cursor);
        for (const o of page.orders) await this.upsertOrder(c, o);
        count += page.orders.length;
        cursor = page.next;
      } while (cursor && count < 20_000);
      const warning = conn.warnings?.length ? `Warning: ${conn.warnings.join(' ')}` : null;
      await this.db.updateTable('commerce_connections').set({ last_sync_at: startedAt, last_error: warning, updated_at: new Date() }).where('id', '=', c.id).execute();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      await this.db.updateTable('commerce_connections').set({ last_error: message.slice(0, 2000), updated_at: new Date() }).where('id', '=', c.id).execute();
      if (e instanceof CommerceError && (e.status === 401 || e.status === 403)) throw new PermanentJobError(message);
      throw e;
    }
    return { orders: count };
  }

  /** Job: product catalog → knowledge base (source = product). */
  async syncProducts(connectionId: string) {
    const c = await this.row(connectionId);
    if (c.status !== 'active' || !this.productSink) return { skipped: true };
    const conn = this.connector(c);
    let cursor: string | null = null;
    let count = 0;
    const seen = new Set<string>();
    do {
      const page = await conn.products(cursor);
      cursor = page.next;
      count += page.products.length;
      for (const p of page.products) seen.add(p.externalId);
      await this.productSink(c.store_id, c.id, page.products, !cursor, seen);
    } while (cursor && count < 10_000);
    return { products: count };
  }

  /**
   * Link snapshots to a (new) customer by email, and fetch their recent
   * orders live from every active connection of the store.
   */
  async refreshCustomerOrders(customerId: string) {
    const cust = await this.db.selectFrom('customers').select(['id', 'store_id', 'email']).where('id', '=', customerId).executeTakeFirst();
    if (!cust?.email) return { skipped: 'no verified email' };
    await this.db
      .updateTable('order_snapshots')
      .set({ customer_id: cust.id })
      .where('store_id', '=', cust.store_id)
      .where('email', '=', cust.email)
      .where('customer_id', 'is', null)
      .execute();
    const conns = await this.db.selectFrom('commerce_connections').selectAll().where('store_id', '=', cust.store_id).where('status', '=', 'active').execute();
    let n = 0;
    for (const c of conns) {
      try {
        for (const o of await this.connector(c).ordersByEmail(cust.email, 20)) {
          await this.upsertOrder(c, o);
          n++;
        }
      } catch (e) {
        this.logger.warn(`Order lookup on ${c.name} failed: ${e instanceof Error ? e.message : e}`);
      }
    }
    return { orders: n };
  }

  /** Inbound store webhook (orders/create, orders/updated). */
  async webhook(key: string, raw: Buffer | undefined, headers: Record<string, string | string[] | undefined>, body: unknown) {
    const c = await this.db.selectFrom('commerce_connections').selectAll().where('webhook_key', '=', key).executeTakeFirst();
    if (!c || !raw) return { ok: false as const };
    const conn = this.connector(c);
    const topic = conn.verifyWebhook(raw, headers);
    if (!topic) return { ok: false as const };
    // Catalog changes: refresh the product knowledge (debounced by the job queue's dedupe).
    if (/^(product|price|inventory)\./.test(topic)) {
      await this.jobs.enqueue('commerce.sync_products', { connectionId: c.id }, { dedupeKey: `sync_products:${c.id}`, delayMs: 60_000 });
      return { ok: true as const, topic };
    }
    if (!/order/i.test(topic)) return { ok: true as const, ignored: topic };
    const order = conn.webhookOrder(body);
    if (order) await this.upsertOrder(c, order);
    return { ok: true as const, topic };
  }

  // ---------- reading (sidebar and AI tools) ----------
  /** True when the store has a connection that can answer live stock (CatalogHound). */
  async hasLiveStock(storeId: string): Promise<boolean> {
    const c = await this.db
      .selectFrom('commerce_connections')
      .select('id')
      .where('store_id', '=', storeId)
      .where('status', '=', 'active')
      .where('platform', '=', 'cataloghound')
      .executeTakeFirst();
    return !!c;
  }

  /**
   * Live stock via the store's CatalogHound connection (reuses its chk_
   * token). null = no such connection; [] = connected but nothing matched.
   * Throws on connection failure so callers can degrade honestly.
   */
  async liveStock(storeId: string, query: string): Promise<StockLevel[] | null> {
    const conns = await this.db
      .selectFrom('commerce_connections')
      .selectAll()
      .where('store_id', '=', storeId)
      .where('status', '=', 'active')
      .where('platform', '=', 'cataloghound')
      .execute();
    let connected = false;
    for (const c of conns) {
      const conn = this.connector(c);
      if (!conn.stock) continue;
      connected = true;
      const rows = await conn.stock(query);
      if (rows.length) return rows;
    }
    return connected ? [] : null;
  }

  async ordersForCustomer(customerId: string, limit = 10): Promise<OrderView[]> {
    const rows = await this.db.selectFrom('order_snapshots').selectAll().where('customer_id', '=', customerId).orderBy('placed_at', 'desc').limit(limit).execute();
    return rows.map(orderView);
  }

  /**
   * One order by number, but only if it belongs to this customer (same
   * customer id or same verified email). Prevents looking up other people's
   * orders by guessing numbers.
   */
  async orderForCustomer(customerId: string, number: string): Promise<OrderView | null> {
    const cust = await this.db.selectFrom('customers').select(['id', 'store_id', 'email']).where('id', '=', customerId).executeTakeFirst();
    if (!cust) return null;
    const n = number.trim().replace(/^#/, '');
    if (!n) return null;
    const candidates = [`#${n}`, n];
    const local = await this.db.selectFrom('order_snapshots').selectAll().where('store_id', '=', cust.store_id).where('order_number', 'in', candidates).execute();
    const own = local.find((o) => o.customer_id === cust.id || (cust.email && o.email === cust.email));
    if (own) return orderView(own);
    if (local.length) return null; // exists but belongs to someone else
    // Not synced yet: ask the store, then apply the same ownership check.
    if (!cust.email) return null;
    const conns = await this.db.selectFrom('commerce_connections').selectAll().where('store_id', '=', cust.store_id).where('status', '=', 'active').execute();
    for (const c of conns) {
      try {
        const o = await this.connector(c).orderByNumber(n);
        if (!o) continue;
        const id = await this.upsertOrder(c, o);
        if (normaliseEmail(o.email) === cust.email) {
          return orderView(await this.db.selectFrom('order_snapshots').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
        }
        return null;
      } catch (e) {
        this.logger.warn(`Order lookup on ${c.name} failed: ${e instanceof Error ? e.message : e}`);
      }
    }
    return null;
  }

  /** Periodic incremental sync of every active connection. */
  async scheduleSyncs() {
    const conns = await this.db.selectFrom('commerce_connections').select('id').where('status', '=', 'active').execute();
    for (const c of conns) await this.jobs.enqueue('commerce.sync_orders', { connectionId: c.id, full: false }, { dedupeKey: `sync_orders:${c.id}` });
  }
}
