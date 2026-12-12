import { HttpStatus, Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { DATABASE, type Database } from '../db/database.js';
import { ApiError, invalid, notFound } from '../common/errors.js';
import { newId, randomToken, sha256 } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { RateLimiter } from '../common/rate-limiter.js';
import { CustomersService } from '../customers/customers.service.js';
import { EmailService } from '../email/email.service.js';
import { EventBus } from '../events/event-bus.js';
import { JobsService } from '../jobs/jobs.js';
import { DEFAULT_AUTO_REPLY, type AutoReplySettings } from '../stores/business-hours.js';

/**
 * Customer satisfaction: when a conversation is resolved (and stays resolved
 * for the store's delay), the customer gets an email with a 1-5 rating link.
 * One survey per conversation per day; reopened conversations are not asked.
 */
@Injectable()
export class CsatService implements OnModuleInit {
  private readonly logger = new Logger('CSAT');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly bus: EventBus,
    private readonly jobs: JobsService,
    private readonly customers: CustomersService,
    private readonly email: EmailService,
    private readonly limiter: RateLimiter,
  ) {
    jobs.register({ type: 'csat.send', maxAttempts: 3, run: (ctx) => this.send(ctx.job.payload.surveyId, ctx.job.payload.token) });
  }

  onModuleInit() {
    this.bus.subscribe((e) => {
      if (e.type === 'conversation.status_changed' && e.data?.to === 'resolved') {
        void this.schedule(e.conversationId).catch((err) => this.logger.warn(`CSAT scheduling failed: ${err}`));
      }
    });
  }

  private settings(autoReply: string | null): AutoReplySettings['csat'] {
    return { ...DEFAULT_AUTO_REPLY.csat, ...(parseJson<Partial<AutoReplySettings>>(autoReply, {}).csat ?? {}) };
  }

  async schedule(conversationId: string) {
    const conv = await this.db
      .selectFrom('conversations')
      .innerJoin('stores', 'stores.id', 'conversations.store_id')
      .innerJoin('channels', 'channels.id', 'conversations.channel_id')
      .select(['conversations.id', 'conversations.store_id', 'conversations.customer_id', 'conversations.assignee_id', 'conversations.first_response_at', 'stores.auto_reply', 'channels.kind'])
      .where('conversations.id', '=', conversationId)
      .executeTakeFirst();
    if (!conv) return null;
    const s = this.settings(conv.auto_reply);
    if (!s.enabled) return null;
    // Nothing was answered: nothing to rate.
    if (!conv.first_response_at) return null;
    const recent = await this.db
      .selectFrom('csat_surveys')
      .select('id')
      .where('conversation_id', '=', conversationId)
      .where('created_at', '>', new Date(Date.now() - 24 * 3600_000))
      .executeTakeFirst();
    if (recent) return null;
    // Website chats are asked inside the widget (works without an email address).
    if (conv.kind === 'widget') {
      const id = newId();
      await this.db
        .insertInto('csat_surveys')
        .values({ id, store_id: conv.store_id, conversation_id: conv.id, customer_id: conv.customer_id, assignee_id: conv.assignee_id, token_hash: sha256(randomToken(24)), email: '', status: 'widget', rating: null, comment: null, created_at: new Date(), sent_at: new Date(), responded_at: null })
        .execute();
      return id;
    }
    const contact = await this.customers.contactEmail(conv.customer_id);
    if (!contact) return null;
    const token = randomToken(24);
    const id = newId();
    await this.db
      .insertInto('csat_surveys')
      .values({
        id,
        store_id: conv.store_id,
        conversation_id: conv.id,
        customer_id: conv.customer_id,
        assignee_id: conv.assignee_id,
        token_hash: sha256(token),
        email: contact.email,
        status: 'scheduled',
        rating: null,
        comment: null,
        created_at: new Date(),
        sent_at: null,
        responded_at: null,
      })
      .execute();
    // The raw token only lives in the job payload until the email is sent.
    await this.jobs.enqueue('csat.send', { surveyId: id, token }, { delayMs: Math.max(0, s.delayMinutes) * 60_000, priority: 8 });
    return id;
  }

  async send(surveyId: string, token: string) {
    const survey = await this.db.selectFrom('csat_surveys').selectAll().where('id', '=', surveyId).executeTakeFirst();
    if (!survey || survey.status !== 'scheduled') return { skipped: 'not scheduled' };
    const conv = await this.db
      .selectFrom('conversations')
      .innerJoin('stores', 'stores.id', 'conversations.store_id')
      .select(['conversations.status', 'conversations.number', 'conversations.subject', 'stores.name', 'stores.auto_reply'])
      .where('conversations.id', '=', survey.conversation_id)
      .executeTakeFirst();
    if (!conv || conv.status !== 'resolved') {
      await this.db.updateTable('csat_surveys').set({ status: 'cancelled' }).where('id', '=', surveyId).execute();
      return { skipped: 'conversation reopened' };
    }
    const s = this.settings(conv.auto_reply);
    const link = `${this.cfg.publicUrl}/rate/${token}`;
    const text = `${s.text}\n\n${link}\n\n— ${conv.name}`;
    const ok = await this.email.sendFromStore(survey.store_id, survey.email, `${conv.name}: how did we do? [#${conv.number}]`, text, survey.id);
    if (!ok) {
      await this.db.updateTable('csat_surveys').set({ status: 'cancelled' }).where('id', '=', surveyId).execute();
      return { skipped: 'store has no usable email channel' };
    }
    await this.db.updateTable('csat_surveys').set({ status: 'sent', sent_at: new Date() }).where('id', '=', surveyId).execute();
    return { to: survey.email };
  }

  private async byToken(token: string) {
    const survey = await this.db.selectFrom('csat_surveys').selectAll().where('token_hash', '=', sha256(token)).executeTakeFirst();
    if (!survey || survey.status === 'cancelled') throw notFound('Survey');
    return survey;
  }

  /** Public: what the rating page shows. */
  async view(token: string) {
    const s = await this.byToken(token);
    const store = await this.db.selectFrom('stores').select('name').where('id', '=', s.store_id).executeTakeFirstOrThrow();
    return { storeName: store.name, rating: s.rating, comment: s.comment, answered: s.status === 'answered' };
  }

  /** Public: record (or change) the rating. Expires after 30 days. */
  async answer(token: string, ip: string | null, dto: { rating: number; comment?: string }) {
    await this.limiter.enforce(`csat:${ip}`, 30, 3600_000, 'ratings');
    const s = await this.byToken(token);
    await this.answerSurvey(s, dto);
    return this.view(token);
  }

  /** The widget's rating for the visitor's latest conversation, if one is being asked. */
  async widgetState(conversationId: string) {
    const s = await this.db.selectFrom('csat_surveys').select(['status', 'rating']).where('conversation_id', '=', conversationId).where('status', 'in', ['widget', 'answered']).orderBy('created_at', 'desc').executeTakeFirst();
    return s ? { asked: true, rating: s.rating } : { asked: false, rating: null };
  }

  async answerFromWidget(conversationId: string, dto: { rating: number; comment?: string }) {
    const s = await this.db.selectFrom('csat_surveys').selectAll().where('conversation_id', '=', conversationId).where('status', 'in', ['widget', 'answered']).orderBy('created_at', 'desc').executeTakeFirst();
    if (!s) throw notFound('Survey');
    await this.answerSurvey(s, dto);
    return { rating: dto.rating };
  }

  private async answerSurvey(s: { id: string; sent_at: Date | null; conversation_id: string }, dto: { rating: number; comment?: string }) {
    if (!Number.isInteger(dto.rating) || dto.rating < 1 || dto.rating > 5) throw invalid('Rating is 1 to 5');
    if (s.sent_at && Date.now() - s.sent_at.getTime() > 30 * 86400_000) throw new ApiError(HttpStatus.GONE, 'expired', 'This survey has expired');
    await this.db
      .updateTable('csat_surveys')
      .set({ status: 'answered', rating: dto.rating, comment: dto.comment?.trim().slice(0, 2000) || null, responded_at: new Date() })
      .where('id', '=', s.id)
      .execute();
    const conv = await this.db.selectFrom('conversations').select(['id', 'store_id']).where('id', '=', s.conversation_id).executeTakeFirst();
    if (conv) {
      await this.db
        .insertInto('messages')
        .values({
          id: newId(),
          conversation_id: conv.id,
          kind: 'event',
          direction: 'internal',
          sender_type: 'system',
          sender_id: null,
          sender_name: 'ChatHound',
          body_text: `Customer rated ${dto.rating}/5${dto.comment?.trim() ? `: “${dto.comment.trim().slice(0, 300)}”` : ''}`,
          body_html: null,
          status: null,
          error: null,
          ai_run_id: null,
          mentions: null,
          email_message_id: null,
          email_in_reply_to: null,
          email_references: null,
          created_at: new Date(),
          updated_at: new Date(),
        })
        .execute();
      this.bus.emit({ type: 'conversation.updated', storeId: conv.store_id, conversationId: conv.id });
    }
  }

  /** CSAT for a conversation (sidebar). */
  async forConversation(conversationId: string) {
    const rows = await this.db.selectFrom('csat_surveys').select(['status', 'rating', 'comment', 'sent_at', 'responded_at']).where('conversation_id', '=', conversationId).orderBy('created_at', 'desc').execute();
    return rows.map((r) => ({ status: r.status, rating: r.rating, comment: r.comment, sentAt: r.sent_at, respondedAt: r.responded_at }));
  }
}
