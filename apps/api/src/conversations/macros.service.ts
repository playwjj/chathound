import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import type { MacrosTable } from '../db/schema.js';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { orderView } from '../commerce/order-view.js';

function macroView(m: MacrosTable) {
  return { id: m.id, storeId: m.store_id, name: m.name, body: m.body, tags: parseJson<string[]>(m.tags, []), createdAt: m.created_at, updatedAt: m.updated_at };
}

/**
 * Variables available in macros: {{customer.name}}, {{customer.first_name}}, {{order.number}}, {{order.tracking_url}},
 * {{agent.name}}, {{store.name}}, and custom attributes as {{conversation.attr.<key>}} / {{customer.attr.<key>}}.
 */
export function renderTemplate(body: string, vars: Record<string, string | null | undefined>): string {
  return body.replace(/\{\{\s*([a-z0-9_.]+)\s*\}\}/g, (_, key: string) => vars[key] ?? '');
}

/** Custom attribute values as template variables: prefix.attr.<key>. */
export function attributeVars(prefix: 'conversation' | 'customer', raw: unknown): Record<string, string> {
  const values = parseJson<Record<string, unknown>>(raw as string | null, {});
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [`${prefix}.attr.${k}`, typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v ?? '')]));
}

@Injectable()
export class MacrosService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async list(storeId?: string, storeIds?: string[]) {
    let q = this.db.selectFrom('macros').selectAll().orderBy('name');
    if (storeId) q = q.where((eb) => eb.or([eb('store_id', '=', storeId), eb('store_id', 'is', null)]));
    if (storeIds) q = q.where((eb) => eb.or([eb('store_id', 'in', storeIds.length ? storeIds : ['-']), eb('store_id', 'is', null)]));
    return (await q.execute()).map(macroView);
  }

  async create(actor: Actor, dto: { storeId?: string | null; name: string; body: string; tags?: string[] }) {
    const id = newId();
    const now = new Date();
    await this.db
      .insertInto('macros')
      .values({ id, store_id: dto.storeId ?? null, name: dto.name, body: dto.body, tags: dto.tags ? JSON.stringify(dto.tags) : null, created_by: actor.userId, created_at: now, updated_at: now })
      .execute();
    await this.audit.record(actor, { action: 'macro.created', entityType: 'macro', entityId: id, changes: { name: dto.name } });
    return macroView(await this.db.selectFrom('macros').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
  }

  async update(actor: Actor, id: string, dto: { name?: string; body?: string; tags?: string[] }) {
    const res = await this.db
      .updateTable('macros')
      .set({
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.body !== undefined && { body: dto.body }),
        ...(dto.tags !== undefined && { tags: JSON.stringify(dto.tags) }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .executeTakeFirst();
    if (!Number(res.numUpdatedRows)) throw notFound('Macro');
    await this.audit.record(actor, { action: 'macro.updated', entityType: 'macro', entityId: id, changes: dto });
    return macroView(await this.db.selectFrom('macros').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
  }

  async remove(actor: Actor, id: string) {
    const res = await this.db.deleteFrom('macros').where('id', '=', id).executeTakeFirst();
    if (!Number(res.numDeletedRows)) throw notFound('Macro');
    await this.audit.record(actor, { action: 'macro.deleted', entityType: 'macro', entityId: id });
  }

  /** Render a macro for a conversation (customer, latest order, agent). */
  async render(actor: Actor, macroId: string, conversationId: string) {
    const macro = await this.db.selectFrom('macros').selectAll().where('id', '=', macroId).executeTakeFirst();
    if (!macro) throw notFound('Macro');
    const conv = await this.db
      .selectFrom('conversations')
      .innerJoin('customers', 'customers.id', 'conversations.customer_id')
      .innerJoin('stores', 'stores.id', 'conversations.store_id')
      .select(['conversations.customer_id', 'conversations.custom_attributes as conv_attrs', 'customers.custom_attributes as customer_attrs', 'customers.name', 'customers.email', 'stores.name as store_name'])
      .where('conversations.id', '=', conversationId)
      .executeTakeFirst();
    if (!conv) throw notFound('Conversation');
    const order = await this.db
      .selectFrom('order_snapshots')
      .selectAll()
      .where('customer_id', '=', conv.customer_id)
      .orderBy('placed_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    const o = order ? orderView(order) : null;
    const vars = {
      'customer.name': conv.name ?? '',
      'customer.first_name': conv.name?.split(/\s+/)[0] ?? '',
      'customer.email': conv.email ?? '',
      'order.number': o?.number ?? '',
      'order.status': o?.fulfillmentStatus ?? o?.status ?? '',
      'order.tracking_number': o?.tracking[0]?.number ?? '',
      'order.tracking_url': o?.tracking[0]?.url ?? '',
      'agent.name': actor.name,
      'store.name': conv.store_name,
      ...attributeVars('conversation', conv.conv_attrs),
      ...attributeVars('customer', conv.customer_attrs),
    };
    return { text: renderTemplate(macro.body, vars), tags: parseJson<string[]>(macro.tags, []) };
  }
}
