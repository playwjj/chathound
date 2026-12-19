import { Inject, Injectable } from '@nestjs/common';
import { sql, type Selectable } from 'kysely';
import { DATABASE, type Database } from '../db/database.js';
import type { CustomersTable } from '../db/schema.js';
import { AuditService, type Executor } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { indexRows } from '../attributes/conditions.js';
import type { Page } from '../common/pagination.js';
import { orderView } from '../commerce/order-view.js';

export function normaliseEmail(email: string | null | undefined): string | null {
  const e = email?.trim().toLowerCase();
  return e && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e.slice(0, 255) : null;
}

export function customerView(c: Selectable<CustomersTable>) {
  return {
    id: c.id,
    storeId: c.store_id,
    name: c.name,
    email: c.email,
    phone: c.phone,
    language: c.language,
    timezone: c.timezone,
    tags: parseJson<string[]>(c.tags, []),
    note: c.note,
    customAttributes: parseJson<Record<string, unknown>>(c.custom_attributes ?? null, {}),
    createdAt: c.created_at,
    updatedAt: c.updated_at,
  };
}

/**
 * Customer identity. Merging is conservative: the same email in the same
 * store is the same customer; anything weaker (a widget visitor typing an
 * email) is kept as an unverified claim and never merged automatically —
 * a wrong merge would show A's orders to B.
 */
@Injectable()
export class CustomersService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async row(id: string) {
    const c = await this.db.selectFrom('customers').selectAll().where('id', '=', id).executeTakeFirst();
    if (!c) throw notFound('Customer');
    return c;
  }

  /** Customer for a verified email (inbound mail sender, store order). */
  async findOrCreateByEmail(storeId: string, email: string, name?: string | null, trx: Executor = this.db): Promise<Selectable<CustomersTable>> {
    const e = normaliseEmail(email);
    if (!e) throw invalid('Not an email address');
    const existing = await trx.selectFrom('customers').selectAll().where('store_id', '=', storeId).where('email', '=', e).executeTakeFirst();
    if (existing) {
      if (!existing.name && name) {
        await trx.updateTable('customers').set({ name: name.slice(0, 255), updated_at: new Date() }).where('id', '=', existing.id).execute();
        existing.name = name;
      }
      return existing;
    }
    const now = new Date();
    const id = newId();
    try {
      await trx
        .insertInto('customers')
        .values({ id, store_id: storeId, name: name?.slice(0, 255) ?? null, email: e, phone: null, language: null, timezone: null, tags: null, note: null, created_at: now, updated_at: now })
        .execute();
      await trx.insertInto('customer_identities').values({ id: newId(), store_id: storeId, customer_id: id, kind: 'email', value: e, verified: 1, created_at: now }).execute();
    } catch (err) {
      // Lost a race with another inbound message: use the winner.
      if ((err as { code?: string }).code !== 'ER_DUP_ENTRY') throw err;
      return trx.selectFrom('customers').selectAll().where('store_id', '=', storeId).where('email', '=', e).executeTakeFirstOrThrow();
    }
    return (await trx.selectFrom('customers').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
  }

  /** Anonymous widget visitor: its own customer, keyed by the visitor id. */
  async findOrCreateVisitor(storeId: string, visitorId: string): Promise<Selectable<CustomersTable>> {
    const ident = await this.db
      .selectFrom('customer_identities')
      .select('customer_id')
      .where('store_id', '=', storeId)
      .where('kind', '=', 'widget')
      .where('value', '=', visitorId)
      .executeTakeFirst();
    if (ident) return this.row(ident.customer_id);
    const now = new Date();
    const id = newId();
    await this.db
      .insertInto('customers')
      .values({ id, store_id: storeId, name: null, email: null, phone: null, language: null, timezone: null, tags: null, note: null, created_at: now, updated_at: now })
      .execute();
    await this.db.insertInto('customer_identities').values({ id: newId(), store_id: storeId, customer_id: id, kind: 'widget', value: visitorId, verified: 0, created_at: now }).execute();
    return this.row(id);
  }

  /** A visitor typed their name/email: stored as an unverified claim for follow-up, not a merge. */
  async recordClaim(customerId: string, claim: { name?: string; email?: string }) {
    const c = await this.row(customerId);
    const email = normaliseEmail(claim.email);
    if (claim.email && !email) throw invalid('Not an email address');
    if (claim.name && !c.name) {
      await this.db.updateTable('customers').set({ name: claim.name.slice(0, 255), updated_at: new Date() }).where('id', '=', c.id).execute();
    }
    if (email) {
      await this.db.deleteFrom('customer_identities').where('customer_id', '=', c.id).where('kind', '=', 'email_claim').execute();
      await this.db
        .insertInto('customer_identities')
        .values({ id: newId(), store_id: c.store_id, customer_id: c.id, kind: 'email_claim', value: email, verified: 0, created_at: new Date() })
        .onDuplicateKeyUpdate({ customer_id: c.id })
        .execute();
    }
  }

  /** Email address to follow up on: the verified email, else the visitor's claim. */
  async contactEmail(customerId: string): Promise<{ email: string; verified: boolean } | null> {
    const c = await this.row(customerId);
    if (c.email) return { email: c.email, verified: true };
    const claim = await this.db
      .selectFrom('customer_identities')
      .select('value')
      .where('customer_id', '=', customerId)
      .where('kind', '=', 'email_claim')
      .executeTakeFirst();
    return claim ? { email: claim.value, verified: false } : null;
  }

  /** Whether order data may be shown/used for this customer (a verified email or a store link). */
  async isVerified(customerId: string): Promise<boolean> {
    const c = await this.row(customerId);
    if (c.email) return true;
    const mapped = await this.db.selectFrom('external_mappings').select('id').where('entity_type', '=', 'customer').where('local_id', '=', customerId).executeTakeFirst();
    return !!mapped;
  }

  async list(q: { page: number; pageSize: number; storeId?: string; storeIds?: string[]; q?: string }): Promise<Page<unknown>> {
    let query = this.db.selectFrom('customers');
    if (q.storeId) query = query.where('store_id', '=', q.storeId);
    if (q.storeIds) query = query.where('store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, '\\$&')}%`;
      query = query.where((eb) => eb.or([eb('name', 'like', like), eb('email', 'like', like), eb('phone', 'like', like)]));
    }
    const [rows, count] = await Promise.all([
      query.selectAll().orderBy('updated_at', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
    ]);
    return { data: rows.map(customerView), page: q.page, pageSize: q.pageSize, total: Number(count.n) };
  }

  /** Customer sidebar: profile, identities, orders, conversation history. */
  async detail(id: string) {
    const c = await this.row(id);
    const [identities, orders, conversations] = await Promise.all([
      this.db.selectFrom('customer_identities').selectAll().where('customer_id', '=', id).orderBy('created_at').execute(),
      this.db.selectFrom('order_snapshots').selectAll().where('customer_id', '=', id).orderBy('placed_at', 'desc').limit(50).execute(),
      this.db
        .selectFrom('conversations')
        .innerJoin('channels', 'channels.id', 'conversations.channel_id')
        .select(['conversations.id', 'conversations.number', 'conversations.subject', 'conversations.status', 'conversations.last_message_at', 'channels.kind as channelKind'])
        .where('conversations.customer_id', '=', id)
        .orderBy('conversations.last_message_at', 'desc')
        .limit(50)
        .execute(),
    ]);
    return {
      ...customerView(c),
      verified: await this.isVerified(id),
      identities: identities.map((i) => ({ kind: i.kind, value: i.value, verified: i.verified === 1 })),
      orders: orders.map(orderView),
      conversations: conversations.map((v) => ({
        id: v.id,
        number: v.number,
        subject: v.subject,
        status: v.status,
        channelKind: v.channelKind,
        lastMessageAt: v.last_message_at,
      })),
    };
  }

  async update(actor: Actor, id: string, dto: { name?: string | null; phone?: string | null; language?: string | null; tags?: string[]; note?: string | null }) {
    await this.row(id);
    await this.db
      .updateTable('customers')
      .set({
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.phone !== undefined && { phone: dto.phone }),
        ...(dto.language !== undefined && { language: dto.language }),
        ...(dto.tags !== undefined && { tags: JSON.stringify([...new Set(dto.tags.map((t) => t.trim()).filter(Boolean))]) }),
        ...(dto.note !== undefined && { note: dto.note }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    await this.audit.record(actor, { action: 'customer.updated', entityType: 'customer', entityId: id, changes: dto });
    return this.detail(id);
  }

  /**
   * An agent merges `sourceId` into `targetId` (e.g. a widget visitor who is
   * really the customer behind an email). Explicit, audited, same store only.
   */
  async merge(actor: Actor, targetId: string, sourceId: string) {
    if (targetId === sourceId) throw invalid('Cannot merge a customer into itself');
    const [target, source] = await Promise.all([this.row(targetId), this.row(sourceId)]);
    if (target.store_id !== source.store_id) throw invalid('Customers belong to different stores');
    if (target.email && source.email && target.email !== source.email) {
      throw invalid('Both customers have different verified emails; they are different people');
    }
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable('conversations').set({ customer_id: targetId }).where('customer_id', '=', sourceId).execute();
      await trx.updateTable('order_snapshots').set({ customer_id: targetId }).where('customer_id', '=', sourceId).execute();
      await trx.updateTable('external_mappings').set({ local_id: targetId }).where('entity_type', '=', 'customer').where('local_id', '=', sourceId).execute();
      // Identities: move those the target does not have yet.
      await sql`UPDATE IGNORE customer_identities SET customer_id = ${targetId} WHERE customer_id = ${sourceId}`.execute(trx);
      await trx.deleteFrom('customer_identities').where('customer_id', '=', sourceId).execute();
      const tags = [...new Set([...parseJson<string[]>(target.tags, []), ...parseJson<string[]>(source.tags, [])])];
      const sourceEmail = source.email;
      // Custom attributes: the target's values win, the source fills the gaps.
      const mergedAttributes = { ...parseJson<Record<string, unknown>>(source.custom_attributes, {}), ...parseJson<Record<string, unknown>>(target.custom_attributes, {}) };
      await trx.deleteFrom('customers').where('id', '=', sourceId).execute();
      await trx.deleteFrom('attribute_index').where('target', '=', 'customer').where('record_id', 'in', [sourceId, targetId]).execute();
      await trx
        .updateTable('customers')
        .set({
          name: target.name ?? source.name,
          email: target.email ?? sourceEmail,
          phone: target.phone ?? source.phone,
          tags: JSON.stringify(tags),
          note: [target.note, source.note].filter(Boolean).join('\n\n') || null,
          custom_attributes: Object.keys(mergedAttributes).length ? JSON.stringify(mergedAttributes) : null,
          updated_at: new Date(),
        })
        .where('id', '=', targetId)
        .execute();
      const rows = indexRows('customer', targetId, mergedAttributes);
      if (rows.length) await trx.insertInto('attribute_index').values(rows).execute();
      await this.audit.record(actor, { action: 'customer.merged', entityType: 'customer', entityId: targetId, changes: { mergedFrom: sourceId } }, trx);
    });
    return this.detail(targetId);
  }
}
