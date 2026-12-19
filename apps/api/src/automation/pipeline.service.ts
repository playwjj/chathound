import { Inject, Injectable, Logger, OnApplicationShutdown } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import { HttpStatus } from '@nestjs/common';
import { ApiError, invalid, notFound, errorMessage } from '../common/errors.js';
import { parseJson } from '../common/json.js';
import type { Actor } from '../auth/actor.js';
import { AiService, type Classification } from '../ai/ai.service.js';
import { AiSettingsService } from '../ai/ai-settings.service.js';
import { autoSendBlocker } from '../ai/guardrails.js';
import { AiRunsService } from '../ai/runs.service.js';
import { CommerceService } from '../commerce/commerce.service.js';
import { ConversationsService } from '../conversations/conversations.service.js';
import { renderTemplate, attributeVars } from '../conversations/macros.service.js';
import { JobsService } from '../jobs/jobs.js';
import { EventBus } from '../events/event-bus.js';
import { EmailService } from '../email/email.service.js';
import { SlaService } from './sla.service.js';
import { AssignmentService } from './assignment.service.js';
import { MaintenanceService } from '../maintenance/maintenance.service.js';
import { HealthService } from '../maintenance/health.service.js';
import { isOpen, DEFAULT_AUTO_REPLY, type AutoReplySettings, type BusinessHours } from '../stores/business-hours.js';
import { AutomationService, type RuleFacts } from './automation.service.js';
import { AttributesService } from '../attributes/attributes.service.js';

/** An agent replied within this window: AI drafts only, no auto-replies. */
const HUMAN_ACTIVE_MS = 30 * 60_000;

const HANDOFF_TEXT: Record<string, string> = {
  en: "Thanks for your patience — I'm passing this to a teammate who will get back to you shortly.",
  zh: '感谢您的耐心，我已将您的问题转给同事处理，他们会尽快回复您。',
};

function handoffText(language: string | null | undefined) {
  return HANDOFF_TEXT[(language ?? 'en').slice(0, 2).toLowerCase()] ?? HANDOFF_TEXT.en!;
}

/**
 * What happens after a customer message arrives (job conversation.inbound):
 * 1. refresh the customer's orders (new conversation)
 * 2. AI triage: intent + tier
 * 3. automation rules and auto-replies (acknowledge, outside hours)
 * 4. AI reply per tier: A may go out automatically when every guard passes,
 *    otherwise a draft for an agent; C can never be sent without a human.
 */
@Injectable()
export class PipelineService implements OnApplicationShutdown {
  private readonly logger = new Logger('Pipeline');
  private timer: NodeJS.Timeout | null = null;
  private tick = 0;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly conversations: ConversationsService,
    private readonly ai: AiService,
    private readonly aiSettings: AiSettingsService,
    private readonly runs: AiRunsService,
    private readonly automation: AutomationService,
    private readonly commerce: CommerceService,
    private readonly jobs: JobsService,
    private readonly bus: EventBus,
    private readonly email: EmailService,
    private readonly sla: SlaService,
    private readonly maintenance: MaintenanceService,
    private readonly assignment: AssignmentService,
    private readonly health: HealthService,
    private readonly attributes: AttributesService,
  ) {
    jobs.register({ type: 'conversation.inbound', maxAttempts: 2, run: (ctx) => this.process(ctx.job.payload.conversationId, ctx.job.payload.messageId, ctx.job.payload.created === true) });
    jobs.register({ type: 'ai.draft', maxAttempts: 1, run: (ctx) => this.draftOnDemand(ctx.job.payload.conversationId, ctx.job.payload.instruction) });
  }

  /** Periodic work: wake snoozed conversations (1 min), incremental store sync (15 min). */
  startScheduler() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick++;
      this.conversations.unsnoozeDue().catch((e) => this.logger.warn(String(e)));
      this.sla.checkDue().catch((e) => this.logger.warn(String(e)));
      if (this.tick % 2 === 0) this.email.scheduleImapPolls().catch((e) => this.logger.warn(String(e)));
      if (this.tick % 10 === 5) this.health.alert().catch((e) => this.logger.warn(String(e)));
      if (this.tick % 60 === 1) this.maintenance.run().catch((e) => this.logger.warn(String(e)));
      if (this.tick % 15 === 0) this.commerce.scheduleSyncs().catch((e) => this.logger.warn(String(e)));
    }, 60_000);
    this.timer.unref();
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async process(conversationId: string, messageId: string, created: boolean) {
    const conv = await this.db.selectFrom('conversations').selectAll().where('id', '=', conversationId).executeTakeFirst();
    if (!conv) return { skipped: 'conversation deleted' };
    const msg = await this.db.selectFrom('messages').selectAll().where('id', '=', messageId).executeTakeFirst();
    if (!msg) return { skipped: 'message moved' };
    // Several quick messages: only the newest one is processed (it sees the others as context).
    const newer = await this.db
      .selectFrom('messages')
      .select('id')
      .where('conversation_id', '=', conversationId)
      .where('direction', '=', 'in')
      .where('kind', '=', 'message')
      .where('created_at', '>', msg.created_at)
      .executeTakeFirst();
    if (newer) return { skipped: 'newer message will be processed' };

    const store = await this.db.selectFrom('stores').selectAll().where('id', '=', conv.store_id).executeTakeFirstOrThrow();
    const channel = await this.db.selectFrom('channels').select(['kind']).where('id', '=', conv.channel_id).executeTakeFirstOrThrow();
    const customer = await this.db.selectFrom('customers').select(['id', 'name', 'email', 'custom_attributes']).where('id', '=', conv.customer_id).executeTakeFirstOrThrow();
    if (created && customer.email) {
      await this.commerce.refreshCustomerOrders(customer.id).catch((e) => this.logger.warn(`Order refresh failed: ${e}`));
    }

    const cfg = await this.aiSettings.config(conv.store_id);
    let cls: Classification | null = null;
    // Budget used up: AI pauses, the conversation goes to a human (noted once per conversation).
    if (cfg.enabled && (await this.aiSettings.spend(conv.store_id)).exceeded) {
      const noted = await this.db.selectFrom('messages').select('id').where('conversation_id', '=', conversationId).where('kind', '=', 'event').where('body_text', 'like', 'AI paused%').executeTakeFirst();
      await this.conversations.systemUpdate(conversationId, { needs_human: 1 });
      if (!noted) await this.conversations.event(conversationId, 'AI paused: the monthly AI budget is used up');
      cfg.enabled = false;
    }
    if (cfg.enabled) {
      cls = await this.ai.classify(conversationId, messageId);
      if (cls) {
        await this.conversations.systemUpdate(conversationId, {
          intent: cls.intent,
          intent_confidence: cls.confidence,
          ai_tier: cls.tier,
          ...(cls.language && { language: cls.language }),
          ...(cls.tier === 'C' && { needs_human: 1 }),
        });
      }
    }

    const hours = parseJson<BusinessHours | null>(store.business_hours, null);
    const open = isOpen(hours, store.timezone);
    const latestOrder = await this.db.selectFrom('order_snapshots').select(['fulfillment_status', 'total']).where('customer_id', '=', customer.id).orderBy('placed_at', 'desc').executeTakeFirst();
    const facts: RuleFacts = {
      intent: cls?.intent ?? null,
      text: msg.body_text,
      channelKind: channel.kind,
      newConversation: created,
      latestOrderFulfillment: latestOrder?.fulfillment_status ?? null,
      latestOrderTotal: latestOrder?.total === null || latestOrder?.total === undefined ? null : Number(latestOrder.total),
      outsideHours: !open,
      conversationAttributes: parseJson<Record<string, unknown>>(conv.custom_attributes ?? null, {}),
      customerAttributes: parseJson<Record<string, unknown>>(customer.custom_attributes ?? null, {}),
    };
    const vars = {
      'customer.first_name': customer.name?.split(/\s+/)[0] ?? '',
      'customer.name': customer.name ?? '',
      'store.name': store.name,
      ...attributeVars('conversation', conv.custom_attributes),
      ...attributeVars('customer', customer.custom_attributes),
    };
    const actor: Actor = AutomationService.actor;
    const rules = await this.automation.matching(conv.store_id, facts);
    let disableAi = false;
    let ruleReplied = false;
    for (const r of rules) {
      const a = r.actions;
      if (a.addTags?.length) await this.conversations.addTags(conversationId, a.addTags);
      const patch: Record<string, unknown> = {};
      if (a.assignTo !== undefined) patch.assignee_id = a.assignTo;
      if (a.assignTeam !== undefined) patch.team_id = a.assignTeam;
      if (a.priority) patch.priority = a.priority;
      if (a.needsHuman) patch.needs_human = 1;
      if (Object.keys(patch).length) await this.conversations.systemUpdate(conversationId, patch);
      if (a.setAttributes) {
        try {
          await this.attributes.setConversation(actor, conversationId, a.setAttributes);
        } catch (e) {
          // A definition changed since the rule was saved: note it, do not stop the pipeline.
          await this.conversations.event(conversationId, `Rule "${r.name}" could not set attributes: ${errorMessage(e)}`);
        }
      }
      if (a.reply) {
        await this.conversations.reply(actor, conversationId, { text: renderTemplate(a.reply, vars) }, { senderType: 'system' });
        ruleReplied = true;
      }
      if (a.status) await this.conversations.update(actor, conversationId, { status: a.status });
      if (a.disableAi) disableAi = true;
      await this.conversations.event(conversationId, `Rule "${r.name}" applied`);
    }

    // Auto-assignment for new conversations nobody (no rule) has taken.
    const autoCfg: AutoReplySettings = { ...DEFAULT_AUTO_REPLY, ...parseJson<Partial<AutoReplySettings>>(store.auto_reply, {}) };
    const fresh = created
      ? await this.db
          .selectFrom('conversations')
          .leftJoin('teams', 'teams.id', 'conversations.team_id')
          .select(['conversations.assignee_id', 'conversations.team_id', 'teams.auto_assign'])
          .where('conversations.id', '=', conversationId)
          .executeTakeFirst()
      : undefined;
    // Store-wide auto-assignment, or a team (set by a rule) that assigns its own conversations.
    if (fresh && (autoCfg.autoAssign?.enabled || (fresh.team_id && fresh.auto_assign === 1))) {
      if (!fresh.assignee_id) {
        const agent = await this.assignment.pick(conv.store_id, fresh.team_id);
        if (agent) {
          await this.conversations.systemUpdate(conversationId, { assignee_id: agent });
          const name = (await this.db.selectFrom('users').select('display_name').where('id', '=', agent).executeTakeFirst())?.display_name;
          await this.conversations.event(conversationId, `Auto-assigned to ${name ?? 'an agent'}`);
        }
      }
    }

    // Store auto-replies (not AI).
    const auto: AutoReplySettings = { ...DEFAULT_AUTO_REPLY, ...parseJson<Partial<AutoReplySettings>>(store.auto_reply, {}) };
    if (!ruleReplied && !open && auto.outsideHours.enabled && auto.outsideHours.text.trim()) {
      const recent = await this.db
        .selectFrom('messages')
        .select('id')
        .where('conversation_id', '=', conversationId)
        .where('sender_type', '=', 'system')
        .where('kind', '=', 'message')
        .where('created_at', '>', new Date(Date.now() - 12 * 3600_000))
        .executeTakeFirst();
      if (!recent) {
        await this.conversations.reply(actor, conversationId, { text: renderTemplate(auto.outsideHours.text, vars), status: 'open' }, { senderType: 'system' });
        ruleReplied = true;
      }
    } else if (!ruleReplied && created && auto.acknowledge.enabled && auto.acknowledge.text.trim() && channel.kind === 'email') {
      await this.conversations.reply(actor, conversationId, { text: renderTemplate(auto.acknowledge.text, vars), status: 'open' }, { senderType: 'system' });
    }

    if (!cfg.enabled || disableAi || !cls) return { intent: cls?.intent ?? null, ai: false };
    if (cls.intent === 'spam') return { intent: cls.intent, ai: false };
    if (!cfg.drafts && !(cls.tier === 'A' && cfg.autoReply)) return { intent: cls.intent, ai: false };

    let reply;
    try {
      reply = await this.ai.generateReply(conversationId, { messageId, classification: cls });
    } catch (e) {
      await this.conversations.event(conversationId, `AI reply failed: ${e instanceof Error ? e.message : e}`);
      await this.conversations.systemUpdate(conversationId, { needs_human: 1 });
      return { intent: cls.intent, error: true };
    }

    const lastAgent = await this.db
      .selectFrom('messages')
      .select('created_at')
      .where('conversation_id', '=', conversationId)
      .where('direction', '=', 'out')
      .where('sender_type', 'in', ['agent', 'ai_assisted'])
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    const humanActive = !!lastAgent && Date.now() - lastAgent.created_at.getTime() < HUMAN_ACTIVE_MS;
    const blocker = autoSendBlocker({
      tier: cls.tier,
      intent: cls.intent,
      autoReplyEnabled: cfg.autoReply,
      disabledIntents: cfg.disabledIntents,
      citations: reply.citations,
      availableSources: reply.availableSources,
      handoff: reply.handoff,
      humanActive,
    });

    if (!blocker) {
      await this.conversations.reply(actor, conversationId, { text: reply.text }, { senderType: 'ai_auto', aiRunId: reply.runId });
      await this.runs.setDisposition(reply.runId, 'auto_sent');
      return { intent: cls.intent, tier: cls.tier, disposition: 'auto_sent' };
    }

    // Tier A that could not be verified: hand over now, and tell a live-chat customer.
    // Any guard failing on a factual (tier A) answer is a handover, whatever the model claimed.
    if (cls.tier === 'A' && cfg.autoReply && !humanActive && !cfg.disabledIntents.includes(cls.intent)) {
      await this.conversations.systemUpdate(conversationId, { needs_human: 1 });
      await this.conversations.event(conversationId, `AI handed over: ${reply.handoffReason ?? blocker}`);
      if (channel.kind === 'widget') await this.conversations.reply(actor, conversationId, { text: handoffText(cls.language), status: 'open' }, { senderType: 'system' });
      await this.runs.setDisposition(reply.runId, 'handoff');
      this.bus.emit({ type: 'ai.handoff', storeId: conv.store_id, conversationId, data: { intent: cls.intent, reason: reply.handoffReason ?? blocker } });
      if (reply.text && cfg.drafts) await this.conversations.draft(conversationId, reply.text, reply.runId);
      return { intent: cls.intent, tier: cls.tier, disposition: 'handoff', reason: blocker };
    }
    if (!cfg.drafts || !reply.text) {
      await this.runs.setDisposition(reply.runId, reply.text ? 'skipped' : 'handoff');
      await this.conversations.systemUpdate(conversationId, { needs_human: 1 });
      return { intent: cls.intent, tier: cls.tier, disposition: 'skipped' };
    }
    await this.conversations.draft(conversationId, reply.text, reply.runId);
    if (reply.handoff) await this.conversations.systemUpdate(conversationId, { needs_human: 1 });
    return { intent: cls.intent, tier: cls.tier, disposition: 'draft', reason: blocker };
  }

  /** Agent asks for a (new) AI draft, optionally with an instruction ("shorter", "offer exchange"). */
  async draftOnDemand(conversationId: string, instruction?: string) {
    const conv = await this.conversations.row(conversationId);
    const lastIn = await this.db
      .selectFrom('messages')
      .select('id')
      .where('conversation_id', '=', conversationId)
      .where('direction', '=', 'in')
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    let classification: Classification | null =
      conv.intent && conv.ai_tier ? { intent: conv.intent, confidence: Number(conv.intent_confidence ?? 0), tier: conv.ai_tier as 'A', language: conv.language, orderNumbers: [], runId: '' } : null;
    // Never triaged (AI was off when the message came in): classify now, so the draft's run records intent and tier.
    if (!classification && lastIn) {
      classification = await this.ai.classify(conversationId, lastIn.id);
      if (classification) {
        await this.conversations.systemUpdate(conversationId, {
          intent: classification.intent,
          intent_confidence: classification.confidence,
          ai_tier: classification.tier,
          ...(classification.language && { language: classification.language }),
          ...(classification.tier === 'C' && { needs_human: 1 }),
        });
      }
    }
    const reply = await this.ai.generateReply(conversationId, { messageId: lastIn?.id ?? null, classification, instruction });
    if (!reply.text) {
      await this.runs.setDisposition(reply.runId, 'handoff');
      throw invalid(`The AI could not write a draft: ${reply.handoffReason ?? 'no answer'}`);
    }
    const row = await this.conversations.draft(conversationId, reply.text, reply.runId);
    return { draftId: row.id, runId: reply.runId, handoff: reply.handoff, handoffReason: reply.handoffReason };
  }

  /**
   * Send an AI draft. Tier C drafts need a signed-in person (never an API
   * token or automation): "AI only drafts, a human confirms" is enforced here.
   */
  async sendDraft(actor: Actor, conversationId: string, draftId: string, text?: string) {
    const draft = await this.conversations.messageRow(draftId);
    if (draft.conversation_id !== conversationId || draft.kind !== 'ai_draft') throw notFound('Draft');
    if (draft.status !== 'pending') throw invalid('This draft was already sent, discarded or replaced');
    const conv = await this.conversations.row(conversationId);
    const run = draft.ai_run_id ? await this.runs.get(draft.ai_run_id) : null;
    const tier = run?.tier ?? conv.ai_tier;
    if (actor.kind !== 'user' && tier !== 'A') {
      throw new ApiError(HttpStatus.FORBIDDEN, 'human_required', `Tier ${tier ?? 'B/C'} drafts are sent by a signed-in agent`);
    }
    const finalText = (text ?? draft.body_text).trim();
    const edited = finalText !== draft.body_text.trim();
    const sent = await this.conversations.reply(actor, conversationId, { text: finalText }, { senderType: 'ai_assisted', aiRunId: draft.ai_run_id });
    await this.conversations.setDraftStatus(draftId, 'sent');
    if (draft.ai_run_id) await this.runs.setDisposition(draft.ai_run_id, edited ? 'edited' : 'sent_as_is');
    return sent;
  }

  async discardDraft(conversationId: string, draftId: string) {
    const draft = await this.conversations.messageRow(draftId);
    if (draft.conversation_id !== conversationId || draft.kind !== 'ai_draft') throw notFound('Draft');
    if (draft.status !== 'pending') return;
    await this.conversations.setDraftStatus(draftId, 'discarded');
    if (draft.ai_run_id) await this.runs.setDisposition(draft.ai_run_id, 'discarded');
  }
}
