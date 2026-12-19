import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { DATABASE, type Database } from '../db/database.js';
import type { WebhooksTable } from '../db/schema.js';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { external } from '../common/http.js';
import { newId, randomToken } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { maskSecret, SecretBox } from '../common/secrets.js';
import { EventBus, type HelpdeskEvent } from '../events/event-bus.js';
import { JobsService, PermanentJobError } from '../jobs/jobs.js';

/**
 * Outbound webhook events. Payloads carry ids and the facts an integration
 * needs; message text is included only for customer-visible messages.
 */
export const WEBHOOK_EVENTS = [
  'conversation.created',
  'conversation.status_changed',
  'message.created',
  'ai.auto_replied',
  'ai.handoff',
  'conversation.sla_breached',
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

function view(w: WebhooksTable, box: SecretBox) {
  return {
    id: w.id,
    url: w.url,
    events: parseJson<string[]>(w.events, []),
    secret: maskSecret(box.decrypt(w.secret)),
    isActive: w.is_active === 1,
    createdAt: w.created_at,
  };
}

/** Signature: X-ChatHound-Signature: sha256=<hex HMAC of "<timestamp>.<body>">, X-ChatHound-Timestamp. */
export function sign(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

@Injectable()
export class WebhooksService implements OnModuleInit {
  private readonly logger = new Logger('Webhooks');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly box: SecretBox,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
    private readonly bus: EventBus,
  ) {
    jobs.register({ type: 'webhook.deliver', maxAttempts: 6, run: (ctx) => this.deliver(ctx.job.payload) });
  }

  onModuleInit() {
    this.bus.subscribe((e) => {
      void this.onEvent(e).catch((err) => this.logger.warn(`Webhook dispatch failed: ${err}`));
    });
  }

  async list() {
    return (await this.db.selectFrom('webhooks').selectAll().orderBy('created_at').execute()).map((w) => view(w, this.box));
  }

  private check(url: string, events: string[]) {
    if (!/^https?:\/\//.test(url)) throw invalid('URL starts with http:// or https://');
    const bad = events.filter((e) => !WEBHOOK_EVENTS.includes(e as WebhookEvent));
    if (bad.length || !events.length) throw invalid('Pick at least one known event', { events: WEBHOOK_EVENTS });
  }

  /** The signing secret is returned once, on creation. */
  async create(actor: Actor, dto: { url: string; events: string[] }) {
    this.check(dto.url, dto.events);
    const secret = `whsec_${randomToken(24)}`;
    const id = newId();
    const now = new Date();
    await this.db
      .insertInto('webhooks')
      .values({ id, url: dto.url, events: JSON.stringify([...new Set(dto.events)]), secret: this.box.encrypt(secret), is_active: 1, created_at: now, updated_at: now })
      .execute();
    await this.audit.record(actor, { action: 'webhook.created', entityType: 'webhook', entityId: id, changes: dto });
    return { ...view(await this.db.selectFrom('webhooks').selectAll().where('id', '=', id).executeTakeFirstOrThrow(), this.box), signingSecret: secret };
  }

  async update(actor: Actor, id: string, dto: { url?: string; events?: string[]; isActive?: boolean }) {
    const w = await this.db.selectFrom('webhooks').selectAll().where('id', '=', id).executeTakeFirst();
    if (!w) throw notFound('Webhook');
    this.check(dto.url ?? w.url, dto.events ?? parseJson<string[]>(w.events, []));
    await this.db
      .updateTable('webhooks')
      .set({
        ...(dto.url && { url: dto.url }),
        ...(dto.events && { events: JSON.stringify([...new Set(dto.events)]) }),
        ...(dto.isActive !== undefined && { is_active: dto.isActive ? 1 : 0 }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    await this.audit.record(actor, { action: 'webhook.updated', entityType: 'webhook', entityId: id, changes: dto });
    return view(await this.db.selectFrom('webhooks').selectAll().where('id', '=', id).executeTakeFirstOrThrow(), this.box);
  }

  async remove(actor: Actor, id: string) {
    const r = await this.db.deleteFrom('webhooks').where('id', '=', id).executeTakeFirst();
    if (!Number(r.numDeletedRows)) throw notFound('Webhook');
    await this.audit.record(actor, { action: 'webhook.deleted', entityType: 'webhook', entityId: id });
  }

  /** Send a test event now and report the response. */
  async test(id: string) {
    const w = await this.db.selectFrom('webhooks').selectAll().where('id', '=', id).executeTakeFirst();
    if (!w) throw notFound('Webhook');
    try {
      const status = await this.post(w, { id: `evt_test_${randomToken(6)}`, type: 'webhook.test', createdAt: new Date().toISOString(), data: {} });
      return { ok: status >= 200 && status < 300, status };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Map bus events to webhook events with payloads, then queue one delivery per subscriber. */
  private async onEvent(e: HelpdeskEvent) {
    const hooks = (await this.db.selectFrom('webhooks').selectAll().where('is_active', '=', 1).execute()).map((w) => ({ w, events: parseJson<string[]>(w.events, []) }));
    if (!hooks.length) return;
    const out: Array<{ type: WebhookEvent; data: Record<string, unknown> }> = [];
    const base = { storeId: e.storeId, conversationId: e.conversationId };
    if (e.type === 'conversation.created') out.push({ type: 'conversation.created', data: await this.conversationData(e.conversationId) });
    else if (e.type === 'conversation.status_changed') out.push({ type: 'conversation.status_changed', data: { ...base, ...e.data } });
    else if (e.type === 'ai.handoff') out.push({ type: 'ai.handoff', data: { ...base, ...e.data } });
    else if (e.type === 'conversation.sla_breached') out.push({ type: 'conversation.sla_breached', data: { ...base, ...e.data } });
    else if (e.type === 'message.created' && e.messageId && e.public) {
      const m = await this.db.selectFrom('messages').selectAll().where('id', '=', e.messageId).executeTakeFirst();
      if (!m) return;
      const data = { ...base, messageId: m.id, direction: m.direction, senderType: m.sender_type, text: m.body_text, createdAt: m.created_at };
      out.push({ type: 'message.created', data });
      if (m.sender_type === 'ai_auto') out.push({ type: 'ai.auto_replied', data: { ...data, aiRunId: m.ai_run_id } });
    }
    for (const evt of out) {
      for (const { w, events } of hooks) {
        if (!events.includes(evt.type)) continue;
        await this.jobs.enqueue('webhook.deliver', { webhookId: w.id, event: { id: `evt_${newId()}`, type: evt.type, createdAt: new Date().toISOString(), data: evt.data } });
      }
    }
  }

  private async conversationData(conversationId: string) {
    const c = await this.db
      .selectFrom('conversations')
      .innerJoin('customers', 'customers.id', 'conversations.customer_id')
      .innerJoin('channels', 'channels.id', 'conversations.channel_id')
      .select(['conversations.id', 'conversations.number', 'conversations.store_id', 'conversations.subject', 'conversations.status', 'customers.id as customer_id', 'customers.email', 'customers.name', 'customers.custom_attributes', 'channels.kind'])
      .where('conversations.id', '=', conversationId)
      .executeTakeFirst();
    if (!c) return { conversationId };
    return {
      storeId: c.store_id,
      conversationId: c.id,
      number: c.number,
      subject: c.subject,
      status: c.status,
      channel: c.kind,
      customer: { id: c.customer_id, email: c.email, name: c.name, customAttributes: parseJson<Record<string, unknown>>(c.custom_attributes ?? null, {}) },
    };
  }

  private async post(w: WebhooksTable, event: unknown): Promise<number> {
    const body = JSON.stringify(event);
    const ts = String(Math.floor(Date.now() / 1000));
    const res = await external.fetch(w.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'ChatHound-Webhooks/1',
        'x-chathound-timestamp': ts,
        'x-chathound-signature': sign(this.box.decrypt(w.secret), ts, body),
      },
      body,
      signal: AbortSignal.timeout(15_000),
      redirect: 'manual',
    });
    return res.status;
  }

  async deliver(p: { webhookId: string; event: { type: string } }) {
    const w = await this.db.selectFrom('webhooks').selectAll().where('id', '=', p.webhookId).executeTakeFirst();
    if (!w || w.is_active !== 1) return { skipped: 'webhook removed or off' };
    const status = await this.post(w, p.event);
    if (status >= 200 && status < 300) return { status };
    if (status >= 400 && status < 500 && status !== 408 && status !== 429) throw new PermanentJobError(`Endpoint answered HTTP ${status}`);
    throw new Error(`Endpoint answered HTTP ${status}`);
  }
}
