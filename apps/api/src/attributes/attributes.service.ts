import { Inject, Injectable } from '@nestjs/common';
import { sql, type Selectable } from 'kysely';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { DATABASE, type Database } from '../db/database.js';
import type { AttributeDefinitionsTable } from '../db/schema.js';
import { EventBus } from '../events/event-bus.js';
import { indexRows } from '../attributes/conditions.js';

export const ATTRIBUTE_TARGETS = ['customer', 'conversation'] as const;
export type AttributeTarget = (typeof ATTRIBUTE_TARGETS)[number];
export const ATTRIBUTE_TYPES = ['text', 'number', 'date', 'list', 'checkbox', 'link'] as const;
export type AttributeType = (typeof ATTRIBUTE_TYPES)[number];

const KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_TEXT = 1000;

export function attributeView(d: Selectable<AttributeDefinitionsTable>) {
  return {
    id: d.id,
    appliesTo: d.applies_to as AttributeTarget,
    key: d.key,
    label: d.label,
    type: d.type as AttributeType,
    options: parseJson<string[]>(d.options, []),
    description: d.description,
    position: d.position,
    /** Customer attributes visitors may fill in (pre-chat form, the store page's identify call). */
    visitorEditable: d.visitor_editable === 1,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  };
}
export type AttributeDefinition = ReturnType<typeof attributeView>;

/** One value checked and normalised for its definition; null clears it. */
export function coerce(def: Pick<AttributeDefinition, 'key' | 'label' | 'type' | 'options'>, value: unknown): string | number | boolean | null {
  if (value === null || value === undefined || value === '') return null;
  const bad = (what: string) => invalid(`${def.label}: ${what}`, { key: def.key });
  switch (def.type) {
    case 'text': {
      if (typeof value !== 'string' && typeof value !== 'number') throw bad('text expected');
      const s = String(value).trim();
      if (s.length > MAX_TEXT) throw bad(`at most ${MAX_TEXT} characters`);
      return s || null;
    }
    case 'number': {
      const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
      if (!Number.isFinite(n)) throw bad('a number expected');
      return n;
    }
    case 'date': {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) throw bad('a date (YYYY-MM-DD) expected');
      return value;
    }
    case 'checkbox':
      if (typeof value === 'boolean') return value;
      if (value === 'true' || value === 'false') return value === 'true';
      throw bad('true or false expected');
    case 'list': {
      if (typeof value !== 'string' || !def.options.includes(value)) throw bad(`one of: ${def.options.join(', ')}`);
      return value;
    }
    case 'link': {
      if (typeof value !== 'string' || !/^https?:\/\/\S+$/i.test(value.trim()) || value.length > MAX_TEXT) throw bad('a link starting with http:// or https:// expected');
      return value.trim();
    }
  }
  throw bad('unknown type');
}

/**
 * Custom attributes (Chatwoot-style): the admin defines fields once (plan,
 * VIP since, preferred carrier, warranty number...), agents and the API fill
 * them on customers and conversations. Definitions are global; values live
 * as JSON on the record, validated on every write.
 */
@Injectable()
export class AttributesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly bus: EventBus,
  ) {}

  async list(appliesTo?: AttributeTarget) {
    let q = this.db.selectFrom('attribute_definitions').selectAll().orderBy('position').orderBy('created_at');
    if (appliesTo) q = q.where('applies_to', '=', appliesTo);
    return (await q.execute()).map(attributeView);
  }

  private async row(id: string) {
    const d = await this.db.selectFrom('attribute_definitions').selectAll().where('id', '=', id).executeTakeFirst();
    if (!d) throw notFound('Attribute');
    return d;
  }

  private checkOptions(type: AttributeType, options: string[] | undefined) {
    if (type !== 'list') return null;
    const clean = [...new Set((options ?? []).map((o) => o.trim()).filter(Boolean))];
    if (!clean.length) throw invalid('A list needs at least one option');
    if (clean.length > 100 || clean.some((o) => o.length > 120)) throw invalid('At most 100 options of 120 characters');
    return clean;
  }

  async create(actor: Actor, dto: { appliesTo: AttributeTarget; key: string; label: string; type: AttributeType; options?: string[]; description?: string; visitorEditable?: boolean }) {
    if (dto.visitorEditable && dto.appliesTo !== 'customer') throw invalid('Only customer attributes can be filled in by visitors');
    if (!KEY_RE.test(dto.key)) throw invalid('Key: lowercase letters, digits and underscores, starting with a letter');
    const options = this.checkOptions(dto.type, dto.options);
    const taken = await this.db.selectFrom('attribute_definitions').select('id').where('applies_to', '=', dto.appliesTo).where('key', '=', dto.key).executeTakeFirst();
    if (taken) throw invalid('An attribute with this key already exists');
    const last = await this.db.selectFrom('attribute_definitions').select((eb) => eb.fn.max('position').as('p')).where('applies_to', '=', dto.appliesTo).executeTakeFirst();
    const id = newId();
    const now = new Date();
    await this.db
      .insertInto('attribute_definitions')
      .values({
        id,
        applies_to: dto.appliesTo,
        key: dto.key,
        label: dto.label.trim(),
        type: dto.type,
        options: options ? JSON.stringify(options) : null,
        description: dto.description?.trim() || null,
        position: Number(last?.p ?? -1) + 1,
        visitor_editable: dto.visitorEditable ? 1 : 0,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await this.audit.record(actor, { action: 'attribute.created', entityType: 'attribute', entityId: id, changes: dto });
    return attributeView(await this.row(id));
  }

  /** Key and type are fixed once created (stored values depend on them); label, options, description and order can change. */
  async update(actor: Actor, id: string, dto: { label?: string; options?: string[]; description?: string | null; position?: number; visitorEditable?: boolean }) {
    const d = await this.row(id);
    if (dto.visitorEditable && d.applies_to !== 'customer') throw invalid('Only customer attributes can be filled in by visitors');
    const options = dto.options !== undefined ? this.checkOptions(d.type as AttributeType, dto.options) : undefined;
    await this.db
      .updateTable('attribute_definitions')
      .set({
        ...(dto.label !== undefined && { label: dto.label.trim() }),
        ...(options !== undefined && { options: options ? JSON.stringify(options) : null }),
        ...(dto.description !== undefined && { description: dto.description?.trim() || null }),
        ...(dto.position !== undefined && { position: dto.position }),
        ...(dto.visitorEditable !== undefined && { visitor_editable: dto.visitorEditable ? 1 : 0 }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    await this.audit.record(actor, { action: 'attribute.updated', entityType: 'attribute', entityId: id, changes: dto });
    return attributeView(await this.row(id));
  }

  /** Deleting a definition also removes its values from every record. */
  async remove(actor: Actor, id: string) {
    const d = await this.row(id);
    const table = d.applies_to === 'customer' ? 'customers' : 'conversations';
    const path = `$.${d.key}`;
    await this.db.transaction().execute(async (trx) => {
      await sql`UPDATE ${sql.table(table)} SET custom_attributes = JSON_REMOVE(custom_attributes, ${path}) WHERE JSON_CONTAINS_PATH(custom_attributes, 'one', ${path})`.execute(trx);
      await trx.deleteFrom('attribute_index').where('target', '=', d.applies_to).where('key', '=', d.key).execute();
      await trx.deleteFrom('attribute_definitions').where('id', '=', id).execute();
    });
    await this.audit.record(actor, { action: 'attribute.deleted', entityType: 'attribute', entityId: id, changes: { key: d.key, appliesTo: d.applies_to } });
  }

  /** Validate a partial update against the definitions; unknown keys are refused. */
  async normalise(target: AttributeTarget, current: Record<string, unknown>, patch: Record<string, unknown>) {
    const defs = new Map((await this.list(target)).map((d) => [d.key, d]));
    const next: Record<string, unknown> = {};
    // Values of definitions that no longer exist are dropped on the next write.
    for (const [k, v] of Object.entries(current)) if (defs.has(k)) next[k] = v;
    for (const [k, v] of Object.entries(patch)) {
      const def = defs.get(k);
      if (!def) throw invalid(`Unknown attribute "${k}": define it in Settings → Custom attributes first`, { key: k });
      const value = coerce(def, v);
      if (value === null) delete next[k];
      else next[k] = value;
    }
    return next;
  }

  /** Values a visitor sent: only attributes marked visitor-editable; anything else is refused. */
  /** Throws (changing nothing) unless every key is visitor-editable and every value fits its type. */
  async checkVisitorValues(patch: Record<string, unknown>) {
    const allowed = new Set((await this.list('customer')).filter((d) => d.visitorEditable).map((d) => d.key));
    const refused = Object.keys(patch).filter((k) => !allowed.has(k));
    if (refused.length) throw invalid(`Visitors cannot set: ${refused.join(', ')}`, { keys: refused });
    await this.normalise('customer', {}, patch);
  }

  async setFromVisitor(customerId: string, patch: Record<string, unknown>) {
    await this.checkVisitorValues(patch);
    if (!Object.keys(patch).length) return null;
    return this.setCustomer({ kind: 'system', id: 'widget', name: 'widget visitor', userId: null, permissions: [], ip: null }, customerId, patch);
  }

  async setCustomer(actor: Actor, id: string, patch: Record<string, unknown>) {
    const c = await this.db.selectFrom('customers').select(['id', 'custom_attributes']).where('id', '=', id).executeTakeFirst();
    if (!c) throw notFound('Customer');
    const next = await this.normalise('customer', parseJson(c.custom_attributes, {}), patch);
    await this.write('customer', id, next);
    await this.audit.record(actor, { action: 'customer.attributes_updated', entityType: 'customer', entityId: id, changes: patch });
    return next;
  }

  /** Values and their index row set, in one transaction. */
  private async write(target: AttributeTarget, id: string, next: Record<string, unknown>) {
    await this.db.transaction().execute(async (trx) => {
      await trx
        .updateTable(target === 'customer' ? 'customers' : 'conversations')
        .set({ custom_attributes: Object.keys(next).length ? JSON.stringify(next) : null, updated_at: new Date() })
        .where('id', '=', id)
        .execute();
      await trx.deleteFrom('attribute_index').where('target', '=', target).where('record_id', '=', id).execute();
      const rows = indexRows(target, id, next);
      if (rows.length) await trx.insertInto('attribute_index').values(rows).execute();
    });
  }

  async setConversation(actor: Actor, id: string, patch: Record<string, unknown>) {
    const c = await this.db.selectFrom('conversations').select(['id', 'store_id', 'custom_attributes']).where('id', '=', id).executeTakeFirst();
    if (!c) throw notFound('Conversation');
    const next = await this.normalise('conversation', parseJson(c.custom_attributes, {}), patch);
    await this.write('conversation', id, next);
    await this.audit.record(actor, { action: 'conversation.attributes_updated', entityType: 'conversation', entityId: id, changes: patch });
    this.bus.emit({ type: 'conversation.updated', storeId: c.store_id, conversationId: id });
    return next;
  }
}
