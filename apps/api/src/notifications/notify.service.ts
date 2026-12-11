import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { DATABASE, type Database } from '../db/database.js';
import { EmailService } from '../email/email.service.js';
import { EventBus } from '../events/event-bus.js';
import { JobsService } from '../jobs/jobs.js';

/**
 * Emails agents when they are @mentioned in a note or a conversation is
 * assigned to them by someone else (or by automation). Each agent can turn
 * either off in their profile. Sent through the store's email channel.
 */
@Injectable()
export class NotifyService implements OnModuleInit {
  private readonly logger = new Logger('Notify');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly bus: EventBus,
    private readonly jobs: JobsService,
    private readonly email: EmailService,
  ) {
    jobs.register({ type: 'notify.email', maxAttempts: 3, run: (ctx) => this.send(ctx.job.payload) });
  }

  onModuleInit() {
    this.bus.subscribe((e) => {
      const d = (e.data ?? {}) as { mentions?: string[]; by?: string; byId?: string | null; assigneeId?: string };
      let work: Promise<unknown> | null = null;
      if (e.type === 'note.mentioned' && d.mentions?.length) {
        work = Promise.all(d.mentions.map((u) => this.queue(u, 'mention', e.conversationId, e.messageId ?? null, d.by ?? '')));
      } else if (e.type === 'conversation.assigned' && d.assigneeId && d.assigneeId !== d.byId) {
        work = this.queue(d.assigneeId, 'assign', e.conversationId, null, d.by ?? '');
      }
      void work?.catch((err) => this.logger.warn(`Notification failed: ${err}`));
    });
  }

  private async queue(userId: string, kind: 'mention' | 'assign', conversationId: string, messageId: string | null, by: string) {
    const u = await this.db.selectFrom('users').select(['email', 'is_active', 'notify_email_mention', 'notify_email_assign']).where('id', '=', userId).executeTakeFirst();
    if (!u?.email || u.is_active !== 1) return;
    if (kind === 'mention' ? u.notify_email_mention !== 1 : u.notify_email_assign !== 1) return;
    await this.jobs.enqueue('notify.email', { userId, kind, conversationId, messageId, by });
  }

  async send(p: { userId: string; kind: 'mention' | 'assign'; conversationId: string; messageId: string | null; by: string }) {
    const u = await this.db.selectFrom('users').select(['email', 'display_name']).where('id', '=', p.userId).executeTakeFirst();
    const conv = await this.db
      .selectFrom('conversations')
      .innerJoin('customers', 'customers.id', 'conversations.customer_id')
      .select(['conversations.store_id', 'conversations.number', 'conversations.subject', 'customers.name', 'customers.email'])
      .where('conversations.id', '=', p.conversationId)
      .executeTakeFirst();
    if (!u?.email || !conv) return { skipped: 'gone' };
    const who = conv.name || conv.email || 'a visitor';
    const link = `${this.cfg.publicUrl}/inbox/${p.conversationId}`;
    let subject: string;
    let text: string;
    if (p.kind === 'mention') {
      const note = p.messageId ? await this.db.selectFrom('messages').select('body_text').where('id', '=', p.messageId).executeTakeFirst() : null;
      subject = `${p.by} mentioned you in #${conv.number}`;
      text = `${p.by} mentioned you in a note on conversation #${conv.number} with ${who}${conv.subject ? ` (“${conv.subject}”)` : ''}:\n\n${(note?.body_text ?? '').slice(0, 2000)}\n\nOpen: ${link}`;
    } else {
      subject = `#${conv.number} was assigned to you`;
      text = `${p.by} assigned conversation #${conv.number} with ${who}${conv.subject ? ` (“${conv.subject}”)` : ''} to you.\n\nOpen: ${link}\n\nYou can turn these emails off in your profile.`;
    }
    const sent = await this.email.sendFromStore(conv.store_id, u.email, `[ChatHound] ${subject}`, text, `n${p.conversationId}`);
    return sent ? { to: u.email } : { skipped: 'store has no email channel' };
  }
}
