import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import { parseJson } from '../common/json.js';
import { EventBus } from '../events/event-bus.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { addBusinessMinutes, DEFAULT_AUTO_REPLY, type AutoReplySettings, type BusinessHours } from '../stores/business-hours.js';

/**
 * SLA timer: each customer message starts a wait (if none is running); any
 * reply by an agent or the AI ends it. A wait past its due time is escalated
 * once. System messages (auto-replies, handover notices) do not stop the clock.
 */
@Injectable()
export class SlaService implements OnModuleInit {
  private readonly logger = new Logger('SLA');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly bus: EventBus,
    private readonly conversations: ConversationsService,
  ) {}

  onModuleInit() {
    this.bus.subscribe((e) => {
      if (e.type !== 'message.created' || !e.public) return;
      const d = e.data as { direction?: string; senderType?: string } | undefined;
      const job = d?.direction === 'in' ? this.start(e.conversationId) : d?.direction === 'out' && d.senderType !== 'system' ? this.stop(e.conversationId) : null;
      void job?.catch((err) => this.logger.warn(`SLA update failed: ${err}`));
    });
  }

  private sla(autoReply: string | null): AutoReplySettings['sla'] {
    return { ...DEFAULT_AUTO_REPLY.sla, ...(parseJson<Partial<AutoReplySettings>>(autoReply, {}).sla ?? {}) };
  }

  async start(conversationId: string) {
    const c = await this.db
      .selectFrom('conversations')
      .innerJoin('stores', 'stores.id', 'conversations.store_id')
      .select(['conversations.sla_due_at', 'stores.auto_reply', 'stores.business_hours', 'stores.timezone'])
      .where('conversations.id', '=', conversationId)
      .executeTakeFirst();
    if (!c || c.sla_due_at) return; // already waiting: the first unanswered message counts
    const s = this.sla(c.auto_reply);
    if (!s.enabled) return;
    const due = addBusinessMinutes(parseJson<BusinessHours | null>(c.business_hours, null), c.timezone, new Date(), Math.max(1, s.minutes));
    await this.db.updateTable('conversations').set({ sla_due_at: due }).where('id', '=', conversationId).execute();
  }

  async stop(conversationId: string) {
    await this.db.updateTable('conversations').set({ sla_due_at: null }).where('id', '=', conversationId).execute();
  }

  /** Scheduler: escalate open waits that are past due (each wait once). */
  async checkDue(now = new Date()) {
    const due = await this.db
      .selectFrom('conversations')
      .innerJoin('stores', 'stores.id', 'conversations.store_id')
      .select(['conversations.id', 'conversations.store_id', 'conversations.priority', 'conversations.assignee_id', 'stores.auto_reply'])
      .where('conversations.sla_due_at', '<=', now)
      // Not escalated for this wait yet (an older breach of an earlier wait does not count).
      .where((eb) => eb.or([eb('conversations.sla_breached_at', 'is', null), eb('conversations.sla_breached_at', '<', eb.ref('conversations.sla_due_at'))]))
      .where('conversations.status', 'in', ['open', 'pending'])
      .limit(200)
      .execute();
    for (const c of due) {
      const s = this.sla(c.auto_reply);
      const rank = { low: 0, normal: 1, high: 2, urgent: 3 } as Record<string, number>;
      const raise = s.priority && (rank[s.priority] ?? 0) > (rank[c.priority] ?? 1);
      await this.conversations.systemUpdate(c.id, {
        sla_breached_at: now,
        needs_human: 1,
        ...(raise && { priority: s.priority! }),
        ...(s.assignTo && { assignee_id: s.assignTo }),
      });
      await this.conversations.addTags(c.id, ['sla-breached']);
      await this.conversations.event(c.id, `No reply within ${s.minutes} business minutes: escalated`);
      this.bus.emit({ type: 'conversation.sla_breached', storeId: c.store_id, conversationId: c.id, data: { minutes: s.minutes } });
    }
    return due.length;
  }
}
