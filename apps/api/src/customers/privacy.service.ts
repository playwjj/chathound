import { Inject, Injectable } from '@nestjs/common';
import { unlink } from 'node:fs/promises';
import { DATABASE, type Database } from '../db/database.js';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { FileStore } from '../common/files.js';
import { parseJson } from '../common/json.js';
import { orderView } from '../commerce/order-view.js';
import { customerView } from './customers.service.js';

/**
 * Data subject requests: export everything held about a customer, or erase
 * it. Erasure removes conversations (messages, attachment files, tags, AI
 * runs, surveys), order snapshots, identities and platform mappings; audit
 * entries about the customer keep who-did-what but lose their payload.
 * The store itself (Shopify/Woo) is not touched: erase there separately.
 */
@Injectable()
export class PrivacyService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly files: FileStore,
  ) {}

  private async customer(id: string) {
    const c = await this.db.selectFrom('customers').selectAll().where('id', '=', id).executeTakeFirst();
    if (!c) throw notFound('Customer');
    return c;
  }

  async export(actor: Actor, id: string) {
    const c = await this.customer(id);
    const [identities, conversations, orders, surveys] = await Promise.all([
      this.db.selectFrom('customer_identities').select(['kind', 'value', 'verified', 'created_at']).where('customer_id', '=', id).execute(),
      this.db.selectFrom('conversations').selectAll().where('customer_id', '=', id).orderBy('created_at').execute(),
      this.db
        .selectFrom('order_snapshots')
        .selectAll()
        .where('store_id', '=', c.store_id)
        .where((eb) => eb.or([eb('customer_id', '=', id), ...(c.email ? [eb('email', '=', c.email)] : [])]))
        .orderBy('placed_at')
        .execute(),
      this.db.selectFrom('csat_surveys').select(['conversation_id', 'rating', 'comment', 'sent_at', 'responded_at']).where('customer_id', '=', id).execute(),
    ]);
    const convIds = conversations.map((x) => x.id);
    const messages = convIds.length
      ? await this.db
          .selectFrom('messages')
          .select(['id', 'conversation_id', 'direction', 'sender_type', 'sender_name', 'body_text', 'created_at'])
          .where('conversation_id', 'in', convIds)
          .where('kind', '=', 'message') // internal notes and AI drafts are the merchant's own work product
          .orderBy('created_at')
          .execute()
      : [];
    const atts = messages.length
      ? await this.db.selectFrom('attachments').select(['message_id', 'filename', 'content_type', 'size']).where('message_id', 'in', messages.map((m) => m.id)).execute()
      : [];
    await this.audit.record(actor, { action: 'customer.exported', entityType: 'customer', entityId: id });
    return {
      exportedAt: new Date().toISOString(),
      customer: { ...customerView(c), identities: identities.map((i) => ({ kind: i.kind, value: i.kind === 'widget' || i.kind === 'import' ? '(device id)' : i.value, verified: i.verified === 1, since: i.created_at })) },
      conversations: conversations.map((v) => ({
        number: v.number,
        subject: v.subject,
        status: v.status,
        createdAt: v.created_at,
        messages: messages
          .filter((m) => m.conversation_id === v.id)
          .map((m) => ({
            from: m.direction === 'in' ? 'customer' : m.sender_type === 'ai_auto' ? 'AI assistant' : (m.sender_name ?? 'support'),
            text: m.body_text,
            at: m.created_at,
            attachments: atts.filter((a) => a.message_id === m.id).map((a) => ({ filename: a.filename, type: a.content_type, size: a.size })),
          })),
      })),
      orders: orders.map((o) => {
        const v = orderView(o);
        return { number: v.number, placedAt: v.placedAt, status: v.status, total: v.total, currency: v.currency, items: v.lineItems, shippingAddress: v.shippingAddress, tracking: v.tracking };
      }),
      satisfactionRatings: surveys.filter((s) => s.rating !== null).map((s) => ({ rating: s.rating, comment: s.comment, at: s.responded_at })),
    };
  }

  /** Irreversible. `confirm` must equal the customer's email (or "DELETE" when there is none). */
  async erase(actor: Actor, id: string, confirm: string) {
    const c = await this.customer(id);
    const expected = c.email ?? 'DELETE';
    if (confirm.trim().toLowerCase() !== expected.toLowerCase()) throw invalid(`Type ${c.email ? "the customer's email" : 'DELETE'} to confirm`);
    const convIds = (await this.db.selectFrom('conversations').select('id').where('customer_id', '=', id).execute()).map((x) => x.id);
    const files: string[] = [];
    const counts = { conversations: convIds.length, messages: 0, attachments: 0, orders: 0, aiRuns: 0 };
    await this.db.transaction().execute(async (trx) => {
      if (convIds.length) {
        const atts = await trx
          .selectFrom('attachments')
          .innerJoin('messages', 'messages.id', 'attachments.message_id')
          .select(['attachments.id', 'attachments.file_key'])
          .where('messages.conversation_id', 'in', convIds)
          .execute();
        files.push(...atts.map((a) => a.file_key));
        counts.attachments = atts.length;
        if (atts.length) await trx.deleteFrom('attachments').where('id', 'in', atts.map((a) => a.id)).execute();
        counts.messages = Number((await trx.deleteFrom('messages').where('conversation_id', 'in', convIds).executeTakeFirst()).numDeletedRows);
        counts.aiRuns = Number((await trx.deleteFrom('ai_runs').where('conversation_id', 'in', convIds).executeTakeFirst()).numDeletedRows);
        await trx.deleteFrom('conversation_tags').where('conversation_id', 'in', convIds).execute();
        await trx.deleteFrom('csat_surveys').where('conversation_id', 'in', convIds).execute();
        await trx.deleteFrom('external_mappings').where('entity_type', '=', 'import_conversation').where('local_id', 'in', convIds).execute();
        await trx.deleteFrom('conversations').where('id', 'in', convIds).execute();
      }
      counts.orders = Number(
        (
          await trx
            .deleteFrom('order_snapshots')
            .where('store_id', '=', c.store_id)
            .where((eb) => eb.or([eb('customer_id', '=', id), ...(c.email ? [eb('email', '=', c.email)] : [])]))
            .executeTakeFirst()
        ).numDeletedRows,
      );
      await trx.deleteFrom('csat_surveys').where('customer_id', '=', id).execute();
      await trx.deleteFrom('external_mappings').where('entity_type', '=', 'customer').where('local_id', '=', id).execute();
      await trx.deleteFrom('customer_identities').where('customer_id', '=', id).execute();
      await trx.deleteFrom('customers').where('id', '=', id).execute();
      // Audit keeps the fact that something happened, not the personal data it carried.
      const entries = await trx.selectFrom('audit_logs').select(['id', 'changes']).where((eb) => eb.or([eb('entity_id', '=', id), ...(convIds.length ? [eb('entity_id', 'in', convIds)] : [])])).execute();
      for (const e of entries) {
        if (e.changes && parseJson(e.changes, null) !== null) await trx.updateTable('audit_logs').set({ changes: JSON.stringify({ redacted: 'customer erased' }) }).where('id', '=', e.id).execute();
      }
      await this.audit.record(actor, { action: 'customer.erased', entityType: 'customer', entityId: id, changes: counts }, trx);
    });
    for (const key of files) await unlink(this.files.path(key)).catch(() => {});
    return counts;
  }
}
