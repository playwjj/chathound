import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AccessService } from '../auth/access.service.js';
import { notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { PushService } from './push.service.js';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { DATABASE, type Database } from '../db/database.js';
import { EventBus, type HelpdeskEvent } from '../events/event-bus.js';

export type NotificationKind = 'mention' | 'assign' | 'reply' | 'sla';

/** A folded "new message" is pushed again once the previous one is at least this old. */
const REPUSH_AFTER_MS = 60_000;

/**
 * The bell: in-app notifications per agent. Mentions, assignments by someone
 * else, a customer writing in a conversation assigned to you, and an SLA
 * breach on your conversation (or, unassigned, on your team's). Replies are
 * folded: one unread notification per conversation, refreshed.
 */
@Injectable()
export class InboxNotificationsService implements OnModuleInit {
  private readonly logger = new Logger('Notifications');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly bus: EventBus,
    private readonly access: AccessService,
    private readonly push: PushService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  onModuleInit() {
    this.bus.subscribe((e) => {
      if (e.type === 'notification.created') return;
      void this.handle(e).catch((err) => this.logger.warn(`Notification failed: ${err}`));
    });
  }

  private async handle(e: HelpdeskEvent) {
    const d = (e.data ?? {}) as { mentions?: string[]; by?: string; byId?: string | null; assigneeId?: string; direction?: string; kind?: string };
    if (e.type === 'note.mentioned' && d.mentions?.length) {
      for (const u of d.mentions) await this.add(u, 'mention', e, d.by ?? '');
    } else if (e.type === 'conversation.assigned' && d.assigneeId && d.assigneeId !== d.byId) {
      await this.add(d.assigneeId, 'assign', e, d.by ?? '');
    } else if (e.type === 'message.created' && d.direction === 'in' && d.kind === 'message') {
      const conv = await this.db.selectFrom('conversations').select(['assignee_id']).where('id', '=', e.conversationId).executeTakeFirst();
      const followers = (await this.db.selectFrom('conversation_participants').select('user_id').where('conversation_id', '=', e.conversationId).execute()).map((p) => p.user_id);
      for (const u of new Set([...(conv?.assignee_id ? [conv.assignee_id] : []), ...followers])) await this.add(u, 'reply', e, '');
    } else if (e.type === 'conversation.sla_breached') {
      const conv = await this.db.selectFrom('conversations').select(['assignee_id', 'team_id']).where('id', '=', e.conversationId).executeTakeFirst();
      if (conv?.assignee_id) await this.add(conv.assignee_id, 'sla', e, '');
      else if (conv?.team_id) {
        const members = await this.db.selectFrom('team_members').select('user_id').where('team_id', '=', conv.team_id).execute();
        for (const m of members) await this.add(m.user_id, 'sla', e, '');
      }
    }
  }

  private async add(userId: string, kind: NotificationKind, e: HelpdeskEvent, actorName: string) {
    const user = await this.db.selectFrom('users').select(['is_active']).where('id', '=', userId).executeTakeFirst();
    if (user?.is_active !== 1) return;
    if (!(await this.access.userCanAccess(userId, e.storeId))) return;
    const conv = await this.db
      .selectFrom('conversations')
      .innerJoin('customers', 'customers.id', 'conversations.customer_id')
      .select(['conversations.number', 'conversations.subject', 'customers.name', 'customers.email'])
      .where('conversations.id', '=', e.conversationId)
      .executeTakeFirst();
    if (!conv) return;
    const who = conv.name || conv.email || 'Visitor';
    let text = `#${conv.number} · ${who}${conv.subject ? ` · ${conv.subject}` : ''}`;
    if (kind === 'reply' && e.messageId) {
      const m = await this.db.selectFrom('messages').select('body_text').where('id', '=', e.messageId).executeTakeFirst();
      if (m?.body_text) text = `#${conv.number} · ${who}: ${m.body_text.replace(/\s+/g, ' ')}`;
    }
    text = text.slice(0, 300);
    const now = new Date();
    if (kind === 'reply') {
      // One unread "new reply" per conversation: refresh it instead of piling up.
      const prev = await this.db
        .selectFrom('notifications')
        .select('created_at')
        .where('user_id', '=', userId)
        .where('conversation_id', '=', e.conversationId)
        .where('kind', '=', 'reply')
        .where('read_at', 'is', null)
        .executeTakeFirst();
      const r = await this.db
        .updateTable('notifications')
        .set({ text, message_id: e.messageId ?? null, created_at: now })
        .where('user_id', '=', userId)
        .where('conversation_id', '=', e.conversationId)
        .where('kind', '=', 'reply')
        .where('read_at', 'is', null)
        .executeTakeFirst();
      if (Number(r.numUpdatedRows) > 0) {
        this.ping(userId, e);
        // Folded into the unread one, but the device still hears about it, unless the customer
        // is writing in a burst (last message under a minute ago). Same tag: it replaces, never piles up.
        if (prev && now.getTime() - new Date(prev.created_at).getTime() >= REPUSH_AFTER_MS) this.sendPush(userId, kind, conv.number, e.conversationId);
        return;
      }
    }
    await this.db
      .insertInto('notifications')
      .values({ id: newId(), user_id: userId, kind, conversation_id: e.conversationId, message_id: e.messageId ?? null, actor_name: actorName.slice(0, 120), text, read_at: null, created_at: now })
      .execute();
    this.ping(userId, e);
    this.sendPush(userId, kind, conv.number, e.conversationId);
  }

  /** Push carries no message text, customer details or colleague names: only what happened and where. */
  private sendPush(userId: string, kind: NotificationKind, number: number, conversationId: string) {
    const title = { mention: 'You were mentioned', assign: 'Assigned to you', reply: 'New message', sla: 'SLA breached' }[kind];
    void this.push.send(userId, { title, body: `#${number}`, url: `${this.config.publicUrl}/inbox/${conversationId}`, tag: `c${number}` }).catch(() => undefined);
  }

  /** Tells that agent's open consoles to refresh the bell. */
  private ping(userId: string, e: HelpdeskEvent) {
    this.bus.emit({ type: 'notification.created', storeId: e.storeId, conversationId: e.conversationId, data: { userId } });
  }

  async list(userId: string, q: { unread?: boolean; page: number; pageSize: number }) {
    let base = this.db.selectFrom('notifications').where('user_id', '=', userId);
    if (q.unread) base = base.where('read_at', 'is', null);
    const [rows, total, unread] = await Promise.all([
      base.selectAll().orderBy('created_at', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      base.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
      this.unreadCount(userId),
    ]);
    return {
      data: rows.map((n) => ({
        id: n.id,
        kind: n.kind,
        conversationId: n.conversation_id,
        messageId: n.message_id,
        actorName: n.actor_name,
        text: n.text,
        read: n.read_at !== null,
        createdAt: n.created_at,
      })),
      total: Number(total.n),
      unread,
      page: q.page,
      pageSize: q.pageSize,
    };
  }

  async unreadCount(userId: string) {
    return Number((await this.db.selectFrom('notifications').select((eb) => eb.fn.countAll<number>().as('n')).where('user_id', '=', userId).where('read_at', 'is', null).executeTakeFirstOrThrow()).n);
  }

  async markRead(userId: string, id: string) {
    const r = await this.db.updateTable('notifications').set({ read_at: new Date() }).where('id', '=', id).where('user_id', '=', userId).where('read_at', 'is', null).executeTakeFirst();
    if (!Number(r.numUpdatedRows) && !(await this.db.selectFrom('notifications').select('id').where('id', '=', id).where('user_id', '=', userId).executeTakeFirst())) throw notFound('Notification');
    return { unread: await this.unreadCount(userId) };
  }

  /** All, or those of one conversation (opening it reads them). */
  async markAllRead(userId: string, conversationId?: string) {
    let q = this.db.updateTable('notifications').set({ read_at: new Date() }).where('user_id', '=', userId).where('read_at', 'is', null);
    if (conversationId) q = q.where('conversation_id', '=', conversationId);
    await q.execute();
    return { unread: await this.unreadCount(userId) };
  }

  /** Housekeeping: read ones after 30 days, everything after 90. */
  async cleanup(now = new Date()) {
    const day = 86400_000;
    const a = await this.db.deleteFrom('notifications').where('read_at', '<', new Date(now.getTime() - 30 * day)).executeTakeFirst();
    const b = await this.db.deleteFrom('notifications').where('created_at', '<', new Date(now.getTime() - 90 * day)).executeTakeFirst();
    return Number(a.numDeletedRows) + Number(b.numDeletedRows);
  }
}
