import { AssignmentService } from '../automation/assignment.service.js';
import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database } from '../db/database.js';
import type { ConversationPatch, ConversationRow, MessagesTable } from '../db/schema.js';
import { AuditService, type Executor } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { conflict, invalid, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { indexNumber, isDateValue, type AttrCondition } from '../attributes/conditions.js';
import type { Page } from '../common/pagination.js';
import { EventBus } from '../events/event-bus.js';
import { JobsService } from '../jobs/jobs.js';
import { customerView } from '../customers/customers.service.js';

export const STATUSES = ['open', 'pending', 'resolved', 'snoozed'] as const;
export type ConversationStatus = (typeof STATUSES)[number];
export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
/**
 * User text as a boolean full-text query: every word required, as a prefix.
 * Operators (@ + - < > ( ) ~ * " …) in the input are dropped, so "a@b.com"
 * cannot break the syntax; words under the index's 3-character minimum are skipped.
 */
export function booleanQuery(term: string): string {
  const words = term.match(/[\p{L}\p{N}_]+/gu) ?? [];
  return [...new Set(words.filter((w) => w.length >= 3))].slice(0, 10).map((w) => `+${w}*`).join(' ');
}

/** Most ids one search term expands to (per source). */
const SEARCH_CAP = 2000;

/**
 * Message kinds:
 * - message: visible to the customer (in or out)
 * - note: internal, agents only
 * - ai_draft: an AI suggestion waiting for an agent (never visible to the customer)
 * - event: system line (assigned, status changed, handed over)
 *
 * sender_type: customer | agent | ai_auto (tier A sent by AI) | ai_assisted
 * (agent sent an AI draft, edited or not) | system
 */
export type MessageKind = 'message' | 'note' | 'ai_draft' | 'event';
export type SenderType = 'customer' | 'agent' | 'ai_auto' | 'ai_assisted' | 'system';

export function messageView(m: MessagesTable, attachments: Array<{ id: string; filename: string; content_type: string; size: number }> = []) {
  return {
    id: m.id,
    conversationId: m.conversation_id,
    kind: m.kind as MessageKind,
    direction: m.direction,
    senderType: m.sender_type as SenderType,
    senderId: m.sender_id,
    senderName: m.sender_name,
    text: m.body_text,
    html: m.body_html,
    status: m.status,
    error: m.error,
    aiRunId: m.ai_run_id,
    /** What the agent wrote when the reply was translated into the customer's language. */
    originalText: m.original_text ?? null,
    mentions: parseJson<string[]>(m.mentions, []),
    attachments: attachments.map((a) => ({ id: a.id, filename: a.filename, contentType: a.content_type, size: a.size, url: `/v1/attachments/${a.id}` })),
    createdAt: m.created_at,
  };
}
export type MessageView = ReturnType<typeof messageView>;

export interface InboundMessage {
  storeId: string;
  channelId: string;
  customerId: string;
  /** Append to this conversation (thread match / widget session); otherwise a new one is opened. */
  conversationId?: string | null;
  subject?: string | null;
  text: string;
  html?: string | null;
  senderName?: string | null;
  email?: { messageId: string | null; inReplyTo: string | null; references: string | null };
  attachmentIds?: string[];
  /** When set, attachments must have been uploaded by this owner (widget visitors). */
  attachmentOwner?: string;
  language?: string | null;
}

export interface ListQuery {
  page: number;
  pageSize: number;
  storeId?: string;
  storeIds?: string[];
  status?: string;
  assignee?: string;
  channelId?: string;
  /** A team id, 'mine' (the actor's teams) or 'none'. */
  teamId?: string;
  priority?: string;
  intent?: string;
  aiTier?: string;
  /** Waiting for a reply past the SLA. */
  slaOverdue?: boolean;
  customerId?: string;
  tag?: string;
  needsHuman?: boolean;
  /** Conversations with a note mentioning this user ('me' or a user id). */
  mentioned?: string;
  /** Conversations this user follows ('me' or a user id). */
  participant?: string;
  q?: string;
  /** Custom attribute conditions, all must match. */
  attributes?: AttrCondition[];
}

@Injectable()
export class ConversationsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly events: EventBus,
    private readonly jobs: JobsService,
    private readonly assignment: AssignmentService,
  ) {}

  async row(id: string): Promise<ConversationRow> {
    const c = await this.db.selectFrom('conversations').selectAll().where('id', '=', id).executeTakeFirst();
    if (!c) throw notFound('Conversation');
    return c;
  }

  // ---------- reading ----------
  /** Conversations whose messages match (full-text), newest first, capped. */
  private async fullTextConversationIds(term: string): Promise<string[]> {
    if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(term)) {
      // The default full-text parser keeps a run of CJK characters as one token, so match text instead.
      const like = `%${term.replace(/[%_\\]/g, '\\$&')}%`;
      const rows = await this.db.selectFrom('messages').select('conversation_id').distinct().where('body_text', 'like', like).limit(SEARCH_CAP).execute();
      return rows.map((r) => r.conversation_id);
    }
    const query = booleanQuery(term);
    if (!query) return [];
    const rows = await sql<{ conversation_id: string }>`
      SELECT conversation_id FROM messages
      WHERE MATCH(body_text) AGAINST (${query} IN BOOLEAN MODE)
      GROUP BY conversation_id ORDER BY MAX(created_at) DESC LIMIT ${SEARCH_CAP}`.execute(this.db);
    return rows.rows.map((r) => r.conversation_id);
  }

  /** Customers matching by name or email, or by an order number (#1001, 1001, SO-1001). */
  private async searchCustomerIds(q: ListQuery, term: string, like: string): Promise<string[]> {
    let byName = this.db
      .selectFrom('customers')
      .select('id')
      .where((eb) => eb.or([eb('email', 'like', like), eb('name', 'like', like)]));
    if (q.storeId) byName = byName.where('store_id', '=', q.storeId);
    if (q.storeIds) byName = byName.where('store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    const [named, ordered] = await Promise.all([
      byName.limit(SEARCH_CAP).execute(),
      this.db
        .selectFrom('order_snapshots')
        .select('customer_id')
        .where('customer_id', 'is not', null)
        .where('order_number', 'in', [term, term.startsWith('#') ? term.slice(1) : `#${term}`])
        .limit(100)
        .execute(),
    ]);
    return [...new Set([...named.map((r) => r.id), ...ordered.map((r) => r.customer_id!)])];
  }

  async list(actor: Actor, q: ListQuery): Promise<Page<unknown>> {
    // Filters touch conversations only, so the count needs no joins.
    let query = this.db.selectFrom('conversations');
    if (q.teamId === 'none') query = query.where('conversations.team_id', 'is', null);
    else if (q.teamId === 'mine')
      query = query.where('conversations.team_id', 'in', this.db.selectFrom('team_members').select('team_id').where('user_id', '=', actor.userId ?? '-'));
    else if (q.teamId) query = query.where('conversations.team_id', '=', q.teamId);
    if (q.storeId) query = query.where('conversations.store_id', '=', q.storeId);
    if (q.storeIds) query = query.where('conversations.store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    if (q.status) query = query.where('conversations.status', '=', q.status);
    if (q.priority) query = query.where('conversations.priority', '=', q.priority);
    if (q.intent) query = query.where('conversations.intent', '=', q.intent);
    if (q.aiTier) query = query.where('conversations.ai_tier', '=', q.aiTier);
    if (q.slaOverdue) query = query.where('conversations.sla_due_at', 'is not', null).where('conversations.sla_due_at', '<=', new Date());
    if (q.channelId) query = query.where('conversations.channel_id', '=', q.channelId);
    if (q.customerId) query = query.where('conversations.customer_id', '=', q.customerId);
    if (q.needsHuman !== undefined) query = query.where('conversations.needs_human', '=', q.needsHuman ? 1 : 0);
    if (q.assignee === 'me') query = query.where('conversations.assignee_id', '=', actor.userId ?? '-');
    else if (q.assignee === 'unassigned') query = query.where('conversations.assignee_id', 'is', null);
    else if (q.assignee) query = query.where('conversations.assignee_id', '=', q.assignee);
    if (q.mentioned) {
      const uid = q.mentioned === 'me' ? (actor.userId ?? '-') : q.mentioned;
      query = query.where(
        'conversations.id',
        'in',
        this.db.selectFrom('messages').select('conversation_id').where('kind', '=', 'note').where('mentions', 'like', `%"${uid.replace(/[^A-Z0-9]/gi, '')}"%`),
      );
    }
    if (q.participant) {
      const uid = q.participant === 'me' ? (actor.userId ?? '-') : q.participant;
      query = query.where('conversations.id', 'in', this.db.selectFrom('conversation_participants').select('conversation_id').where('user_id', '=', uid));
    }
    if (q.tag) {
      query = query.where('conversations.id', 'in', this.db.selectFrom('conversation_tags').select('conversation_id').where('tag', '=', q.tag));
    }
    for (const c of q.attributes ?? []) {
      const column = c.target === 'conversation' ? 'conversations.id' : 'conversations.customer_id';
      const negative = c.op === 'ne' || c.op === 'unset';
      query = query.where(column, negative ? 'not in' : 'in', this.attributeMatches(c));
    }
    if (q.q) {
      const term = q.q.trim();
      const like = `%${term.replace(/[%_\\]/g, '\\$&')}%`;
      const num = /^#?\d+$/.test(term) ? Number(term.replace('#', '')) : null;
      // Matching ids are resolved first with separate, bounded queries: as
      // subqueries inside one big OR, MariaDB re-ran the full-text match per row.
      const [ftIds, customerIds] = await Promise.all([this.fullTextConversationIds(term), this.searchCustomerIds(q, term, like)]);
      query = query.where((eb) =>
        eb.or([
          eb('conversations.subject', 'like', like),
          ...(ftIds.length ? [eb('conversations.id', 'in', ftIds)] : []),
          ...(customerIds.length ? [eb('conversations.customer_id', 'in', customerIds)] : []),
          ...(num !== null ? [eb('conversations.number', '=', num)] : []),
        ]),
      );
    }
    const [rows, count] = await Promise.all([
      query
        .innerJoin('customers', 'customers.id', 'conversations.customer_id')
        .innerJoin('channels', 'channels.id', 'conversations.channel_id')
        .leftJoin('users', 'users.id', 'conversations.assignee_id')
        .leftJoin('teams', 'teams.id', 'conversations.team_id')
        .select([
          'conversations.id',
          'conversations.number',
          'conversations.store_id',
          'conversations.channel_id',
          'conversations.subject',
          'conversations.status',
          'conversations.priority',
          'conversations.assignee_id',
          'conversations.intent',
          'conversations.ai_tier',
          'conversations.needs_human',
          'conversations.message_count',
          'conversations.sla_due_at',
          'conversations.sla_breached_at',
          'conversations.last_message_at',
          'conversations.created_at',
          'customers.id as customer_id',
          'customers.name as customer_name',
          'customers.email as customer_email',
          'channels.kind as channel_kind',
          'users.display_name as assignee_name',
          'conversations.team_id',
          'teams.name as team_name',
        ])
        .orderBy('conversations.last_message_at', 'desc')
        .limit(q.pageSize)
        .offset((q.page - 1) * q.pageSize)
        .execute(),
      query.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
    ]);
    const ids = rows.map((r) => r.id);
    const [tags, previews] = await Promise.all([
      ids.length ? this.db.selectFrom('conversation_tags').selectAll().where('conversation_id', 'in', ids).execute() : [],
      ids.length
        ? sql<{ conversation_id: string; body_text: string; sender_type: string }>`
            SELECT m.conversation_id, LEFT(m.body_text, 200) AS body_text, m.sender_type FROM messages m
            JOIN (SELECT conversation_id, MAX(created_at) AS t FROM messages
                  WHERE conversation_id IN (${sql.join(ids)}) AND kind = 'message' GROUP BY conversation_id) x
              ON x.conversation_id = m.conversation_id AND x.t = m.created_at
            WHERE m.kind = 'message' AND m.conversation_id IN (${sql.join(ids)})`.execute(this.db).then((r) => r.rows)
        : [],
    ]);
    return {
      data: rows.map((r) => ({
        id: r.id,
        number: r.number,
        storeId: r.store_id,
        channelId: r.channel_id,
        channelKind: r.channel_kind,
        subject: r.subject,
        status: r.status,
        priority: r.priority,
        assignee: r.assignee_id ? { id: r.assignee_id, name: r.assignee_name } : null,
        team: r.team_id ? { id: r.team_id, name: r.team_name } : null,
        customer: { id: r.customer_id, name: r.customer_name, email: r.customer_email },
        intent: r.intent,
        aiTier: r.ai_tier,
        needsHuman: r.needs_human === 1,
        messageCount: r.message_count,
        sla: { dueAt: r.sla_due_at, breached: !!(r.sla_due_at && r.sla_breached_at && r.sla_breached_at >= r.sla_due_at) },
        tags: tags.filter((t) => t.conversation_id === r.id).map((t) => t.tag),
        preview: previews.find((p) => p.conversation_id === r.id)?.body_text ?? null,
        lastMessageAt: r.last_message_at,
        createdAt: r.created_at,
      })),
      page: q.page,
      pageSize: q.pageSize,
      total: Number(count.n),
    };
  }

  /** Most used tags on open/pending conversations (inbox quick filters). */
  async topTags(storeId?: string, storeIds?: string[]) {
    let q = this.db
      .selectFrom('conversation_tags')
      .innerJoin('conversations', 'conversations.id', 'conversation_tags.conversation_id')
      .select(['conversation_tags.tag', (eb) => eb.fn.countAll<number>().as('n')])
      .where('conversations.status', 'in', ['open', 'pending'])
      .groupBy('conversation_tags.tag')
      .orderBy('n', 'desc')
      .limit(15);
    if (storeId) q = q.where('conversations.store_id', '=', storeId);
    if (storeIds) q = q.where('conversations.store_id', 'in', storeIds.length ? storeIds : ['-']);
    return (await q.execute()).map((r) => ({ tag: r.tag, count: Number(r.n) }));
  }

  /** Counts for the inbox sidebar. */
  async counts(actor: Actor, storeId?: string, storeIds?: string[]) {
    let base = this.db.selectFrom('conversations');
    if (storeId) base = base.where('store_id', '=', storeId);
    if (storeIds) base = base.where('store_id', 'in', storeIds.length ? storeIds : ['-']);
    const count = (qb: typeof base) => qb.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow();
    const [rows, mine, unassigned, needsHuman, mentions, watching] = await Promise.all([
      base.select(['status', (eb) => eb.fn.countAll<number>().as('n')]).groupBy('status').execute(),
      count(base.where('assignee_id', '=', actor.userId ?? '-').where('status', 'in', ['open', 'pending'])),
      count(base.where('assignee_id', 'is', null).where('status', '=', 'open')),
      count(base.where('needs_human', '=', 1).where('status', 'in', ['open', 'pending'])),
      // Mentions and Watching count what their folders list: open conversations.
      count(
        base
          .where('status', '=', 'open')
          .where('id', 'in', this.db.selectFrom('messages').select('conversation_id').where('kind', '=', 'note').where('mentions', 'like', `%"${(actor.userId ?? '-').replace(/[^A-Z0-9]/gi, '')}"%`)),
      ),
      count(base.where('status', '=', 'open').where('id', 'in', this.db.selectFrom('conversation_participants').select('conversation_id').where('user_id', '=', actor.userId ?? '-'))),
    ]);
    return {
      mentions: Number(mentions.n),
      watching: Number(watching.n),
      byStatus: Object.fromEntries(STATUSES.map((s) => [s, Number(rows.find((r) => r.status === s)?.n ?? 0)])),
      mine: Number(mine.n),
      unassigned: Number(unassigned.n),
      needsHuman: Number(needsHuman.n),
    };
  }

  /** Record ids whose attribute satisfies the condition (ne/unset: the ids to exclude), from the indexed copy. */
  private attributeMatches(c: AttrCondition) {
    let q = this.db.selectFrom('attribute_index').select('attribute_index.record_id').where('attribute_index.target', '=', c.target).where('attribute_index.key', '=', c.key);
    if (c.op === 'eq' || c.op === 'ne') {
      const num = typeof c.value === 'boolean' ? null : indexNumber(c.value);
      const text = String(c.value).toLowerCase();
      q = q.where((eb) => (num !== null ? eb.or([eb('attribute_index.value_text', '=', text), eb('attribute_index.value_num', '=', num)]) : eb('attribute_index.value_text', '=', text)));
    } else if (c.op === 'gt' || c.op === 'lt') {
      const op = c.op === 'gt' ? '>' : '<';
      q = isDateValue(c.value) ? q.where('attribute_index.value_text', op, c.value) : q.where('attribute_index.value_num', op, Number(c.value));
    }
    return q;
  }

  async get(id: string) {
    const c = await this.row(id);
    const [customer, channel, assignee, tags, team] = await Promise.all([
      this.db.selectFrom('customers').selectAll().where('id', '=', c.customer_id).executeTakeFirstOrThrow(),
      this.db.selectFrom('channels').select(['id', 'kind', 'name']).where('id', '=', c.channel_id).executeTakeFirstOrThrow(),
      c.assignee_id ? this.db.selectFrom('users').select(['id', 'display_name']).where('id', '=', c.assignee_id).executeTakeFirst() : undefined,
      this.db.selectFrom('conversation_tags').select('tag').where('conversation_id', '=', id).orderBy('tag').execute(),
      c.team_id ? this.db.selectFrom('teams').select(['id', 'name']).where('id', '=', c.team_id).executeTakeFirst() : undefined,
    ]);
    return {
      team: team ? { id: team.id, name: team.name } : null,
      id: c.id,
      number: c.number,
      storeId: c.store_id,
      channel: { id: channel.id, kind: channel.kind, name: channel.name },
      customer: customerView(customer),
      subject: c.subject,
      status: c.status,
      priority: c.priority,
      assignee: assignee ? { id: assignee.id, name: assignee.display_name } : null,
      snoozedUntil: c.snoozed_until,
      language: c.language,
      intent: c.intent,
      intentConfidence: c.intent_confidence === null ? null : Number(c.intent_confidence),
      aiTier: c.ai_tier,
      needsHuman: c.needs_human === 1,
      tags: tags.map((t) => t.tag),
      customAttributes: parseJson<Record<string, unknown>>(c.custom_attributes ?? null, {}),
      messageCount: c.message_count,
      sla: { dueAt: c.sla_due_at, breached: !!(c.sla_due_at && c.sla_breached_at && c.sla_breached_at >= c.sla_due_at), lastBreachAt: c.sla_breached_at },
      firstResponseAt: c.first_response_at,
      resolvedAt: c.resolved_at,
      lastMessageAt: c.last_message_at,
      createdAt: c.created_at,
    };
  }

  async messages(conversationId: string, opts: { publicOnly?: boolean } = {}) {
    await this.row(conversationId);
    let q = this.db.selectFrom('messages').selectAll().where('conversation_id', '=', conversationId);
    if (opts.publicOnly) q = q.where('kind', '=', 'message');
    const rows = await q.orderBy('created_at').orderBy('id').execute();
    const ids = rows.map((r) => r.id);
    const atts = ids.length
      ? await this.db.selectFrom('attachments').select(['id', 'message_id', 'filename', 'content_type', 'size']).where('message_id', 'in', ids).execute()
      : [];
    return rows.map((m) => messageView(m, atts.filter((a) => a.message_id === m.id)));
  }

  async message(id: string) {
    const m = await this.db.selectFrom('messages').selectAll().where('id', '=', id).executeTakeFirst();
    if (!m) throw notFound('Message');
    const atts = await this.db.selectFrom('attachments').select(['id', 'filename', 'content_type', 'size']).where('message_id', '=', id).execute();
    return messageView(m, atts);
  }

  async messageRow(id: string) {
    const m = await this.db.selectFrom('messages').selectAll().where('id', '=', id).executeTakeFirst();
    if (!m) throw notFound('Message');
    return m;
  }

  // ---------- writing ----------
  private async insertMessage(
    conv: ConversationRow,
    m: {
      kind: MessageKind;
      direction: 'in' | 'out' | 'internal';
      senderType: SenderType;
      senderId?: string | null;
      senderName?: string | null;
      text: string;
      html?: string | null;
      status?: string | null;
      aiRunId?: string | null;
      mentions?: string[];
      email?: { messageId: string | null; inReplyTo: string | null; references: string | null };
      attachmentIds?: string[];
      attachmentOwner?: string;
      originalText?: string | null;
    },
  ): Promise<MessagesTable> {
    const id = newId();
    const now = new Date();
    const row: MessagesTable = {
      id,
      conversation_id: conv.id,
      kind: m.kind,
      direction: m.direction,
      sender_type: m.senderType,
      sender_id: m.senderId ?? null,
      sender_name: m.senderName ?? null,
      body_text: m.text,
      body_html: m.html ?? null,
      status: m.status ?? null,
      error: null,
      ai_run_id: m.aiRunId ?? null,
      mentions: m.mentions?.length ? JSON.stringify(m.mentions) : null,
      email_message_id: m.email?.messageId ?? null,
      email_in_reply_to: m.email?.inReplyTo ?? null,
      email_references: m.email?.references ?? null,
      original_text: m.originalText ?? null,
      created_at: now,
      updated_at: now,
    };
    await this.db.transaction().execute(async (trx) => {
      await trx.insertInto('messages').values(row).execute();
      if (m.attachmentIds?.length) {
        let q = trx
          .updateTable('attachments')
          .set({ message_id: id })
          .where('id', 'in', m.attachmentIds)
          .where('message_id', 'is', null)
          .where('store_id', '=', conv.store_id);
        if (m.attachmentOwner) q = q.where('uploaded_by', '=', m.attachmentOwner);
        const res = await q.executeTakeFirst();
        if (Number(res.numUpdatedRows) !== m.attachmentIds.length) throw invalid('Unknown or already used attachment');
      }
      if (m.kind === 'message') {
        await trx
          .updateTable('conversations')
          .set({
            message_count: sql`message_count + 1`,
            last_message_at: now,
            ...(m.direction === 'in' && { last_customer_message_at: now }),
            ...(m.direction === 'out' && !conv.first_response_at && { first_response_at: now }),
            updated_at: now,
          })
          .where('id', '=', conv.id)
          .execute();
      }
    });
    this.events.emit({
      type: 'message.created',
      storeId: conv.store_id,
      conversationId: conv.id,
      messageId: id,
      public: m.kind === 'message',
      data: { kind: m.kind, direction: m.direction, senderType: m.senderType, customerId: conv.customer_id, channelId: conv.channel_id },
    });
    return row;
  }

  /**
   * A customer message from any channel. Opens a conversation if needed,
   * reopens a resolved one, then queues processing (automation, AI triage).
   */
  async ingestInbound(input: InboundMessage) {
    let conv: ConversationRow | null = null;
    if (input.conversationId) conv = await this.row(input.conversationId);
    let created = false;
    if (!conv) {
      const id = newId();
      const now = new Date();
      await this.db
        .insertInto('conversations')
        .values({
          id,
          store_id: input.storeId,
          channel_id: input.channelId,
          customer_id: input.customerId,
          subject: input.subject?.slice(0, 500) ?? null,
          status: 'open',
          priority: 'normal',
          assignee_id: null,
          snoozed_until: null,
          language: input.language ?? null,
          intent: null,
          intent_confidence: null,
          ai_tier: null,
          needs_human: 0,
          message_count: 0,
          last_message_at: now,
          last_customer_message_at: now,
          customer_last_seen_at: now,
          first_response_at: null,
          resolved_at: null,
          created_at: now,
          updated_at: now,
        })
        .execute();
      conv = await this.row(id);
      created = true;
    } else if (conv.status !== 'open') {
      // A reply from the customer reopens the conversation.
      await this.db
        .updateTable('conversations')
        .set({ status: 'open', snoozed_until: null, resolved_at: null, updated_at: new Date() })
        .where('id', '=', conv.id)
        .execute();
      conv = await this.row(conv.id);
    }
    const msg = await this.insertMessage(conv, {
      kind: 'message',
      direction: 'in',
      senderType: 'customer',
      senderId: input.customerId,
      senderName: input.senderName ?? null,
      text: input.text,
      html: input.html ?? null,
      email: input.email,
      attachmentIds: input.attachmentIds,
      attachmentOwner: input.attachmentOwner,
    });
    this.events.emit({ type: created ? 'conversation.created' : 'conversation.updated', storeId: conv.store_id, conversationId: conv.id });
    await this.jobs.enqueue('conversation.inbound', { conversationId: conv.id, messageId: msg.id, created }, { priority: 5 });
    return { conversationId: conv.id, messageId: msg.id, created };
  }

  /**
   * An outbound reply to the customer. Delivery happens in a job (email) or
   * immediately (widget, via the event stream).
   */
  async reply(
    actor: Actor,
    conversationId: string,
    dto: { text: string; html?: string | null; attachmentIds?: string[]; status?: ConversationStatus; originalText?: string | null },
    opts: { senderType?: SenderType; aiRunId?: string | null } = {},
  ) {
    const conv = await this.row(conversationId);
    const text = dto.text.trim();
    if (!text) throw invalid('Reply is empty');
    const channel = await this.db.selectFrom('channels').select(['kind', 'is_active']).where('id', '=', conv.channel_id).executeTakeFirstOrThrow();
    const senderType = opts.senderType ?? (actor.kind === 'system' ? 'system' : 'agent');
    const msg = await this.insertMessage(conv, {
      kind: 'message',
      direction: 'out',
      senderType,
      senderId: actor.kind === 'user' ? actor.id : actor.kind === 'token' ? actor.userId : null,
      senderName: senderType === 'ai_auto' ? 'AI' : actor.name,
      text,
      html: dto.html ?? null,
      status: channel.kind === 'email' ? 'queued' : 'sent',
      aiRunId: opts.aiRunId ?? null,
      attachmentIds: dto.attachmentIds,
      originalText: dto.originalText?.trim() && dto.originalText.trim() !== text ? dto.originalText.trim().slice(0, 100_000) : null,
    });
    if (channel.kind === 'email') {
      await this.jobs.enqueue('email.send', { messageId: msg.id }, { priority: 8, maxAttempts: 5 });
    } else if (channel.kind === 'widget') {
      await this.jobs.enqueue('widget.followup', { messageId: msg.id }, { delayMs: 2 * 60_000 });
    }
    const patch: ConversationPatch = { updated_at: new Date() };
    // Replying moves the ball to the customer, unless the agent says otherwise.
    const nextStatus = dto.status ?? (conv.status === 'open' ? 'pending' : undefined);
    if (nextStatus) Object.assign(patch, this.statusPatch(nextStatus));
    if (senderType === 'agent' || senderType === 'ai_assisted') patch.needs_human = 0;
    if (!conv.assignee_id && actor.kind === 'user') patch.assignee_id = actor.id;
    await this.db.updateTable('conversations').set(patch).where('id', '=', conv.id).execute();
    this.events.emit({ type: 'conversation.updated', storeId: conv.store_id, conversationId: conv.id });
    if (nextStatus && nextStatus !== conv.status) {
      this.events.emit({ type: 'conversation.status_changed', storeId: conv.store_id, conversationId: conv.id, data: { from: conv.status, to: nextStatus } });
    }
    return this.message(msg.id);
  }

  async note(actor: Actor, conversationId: string, dto: { text: string; mentions?: string[] }) {
    const conv = await this.row(conversationId);
    if (!dto.text.trim()) throw invalid('Note is empty');
    const mentions = dto.mentions?.length
      ? (await this.db.selectFrom('users').select('id').where('id', 'in', dto.mentions).execute()).map((u) => u.id)
      : [];
    const msg = await this.insertMessage(conv, {
      kind: 'note',
      direction: 'internal',
      senderType: actor.kind === 'system' ? 'system' : 'agent',
      senderId: actor.userId,
      senderName: actor.name,
      text: dto.text.trim(),
      mentions,
    });
    if (mentions.length) this.events.emit({ type: 'note.mentioned', storeId: conv.store_id, conversationId: conv.id, messageId: msg.id, data: { mentions, by: actor.name } });
    return this.message(msg.id);
  }

  /** System line in the timeline (handover, auto-assignment, ...). */
  async event(conversationId: string, text: string) {
    const conv = await this.row(conversationId);
    return this.insertMessage(conv, { kind: 'event', direction: 'internal', senderType: 'system', senderName: 'ChatHound', text });
  }

  /** An AI draft waiting for an agent. */
  async draft(conversationId: string, text: string, aiRunId: string) {
    const conv = await this.row(conversationId);
    // A newer draft replaces older pending ones.
    await this.db
      .updateTable('messages')
      .set({ status: 'superseded', updated_at: new Date() })
      .where('conversation_id', '=', conversationId)
      .where('kind', '=', 'ai_draft')
      .where('status', '=', 'pending')
      .execute();
    const row = await this.insertMessage(conv, {
      kind: 'ai_draft',
      direction: 'internal',
      senderType: 'system',
      senderName: 'AI draft',
      text,
      status: 'pending',
      aiRunId,
    });
    this.events.emit({ type: 'ai.draft_ready', storeId: conv.store_id, conversationId, messageId: row.id });
    return row;
  }

  async setDraftStatus(draftId: string, status: 'sent' | 'discarded') {
    await this.db.updateTable('messages').set({ status, updated_at: new Date() }).where('id', '=', draftId).execute();
  }

  async markDelivery(messageId: string, status: 'sent' | 'failed', error?: string | null, emailMessageId?: string | null) {
    const m = await this.messageRow(messageId);
    await this.db
      .updateTable('messages')
      .set({ status, error: error ?? null, ...(emailMessageId && { email_message_id: emailMessageId }), updated_at: new Date() })
      .where('id', '=', messageId)
      .execute();
    const conv = await this.row(m.conversation_id);
    this.events.emit({ type: 'message.updated', storeId: conv.store_id, conversationId: conv.id, messageId, public: m.kind === 'message' });
  }

  private statusPatch(status: ConversationStatus, snoozedUntil?: Date | null): ConversationPatch {
    if (status === 'snoozed' && !snoozedUntil) snoozedUntil = new Date(Date.now() + 24 * 3600_000);
    return {
      status,
      snoozed_until: status === 'snoozed' ? snoozedUntil! : null,
      resolved_at: status === 'resolved' ? new Date() : null,
    };
  }

  async update(
    actor: Actor,
    id: string,
    dto: { status?: ConversationStatus; priority?: string; assigneeId?: string | null; teamId?: string | null; snoozedUntil?: Date | null; tags?: string[]; needsHuman?: boolean },
  ) {
    const conv = await this.row(id);
    const team = dto.teamId ? await this.db.selectFrom('teams').select(['id', 'name', 'auto_assign']).where('id', '=', dto.teamId).executeTakeFirst() : null;
    if (dto.teamId && !team) throw invalid('Unknown team');
    if (dto.assigneeId) {
      const u = await this.db.selectFrom('users').select(['id', 'is_active']).where('id', '=', dto.assigneeId).executeTakeFirst();
      if (!u || u.is_active !== 1) throw invalid('Unknown or inactive agent');
      const limited = await this.db.selectFrom('user_stores').select('store_id').where('user_id', '=', dto.assigneeId).execute();
      if (limited.length && !limited.some((r) => r.store_id === conv.store_id)) throw invalid('That agent does not work on this store');
    }
    if (dto.snoozedUntil && dto.snoozedUntil <= new Date()) throw invalid('Snooze until a time in the future');
    const patch: ConversationPatch = { updated_at: new Date() };
    if (dto.status) Object.assign(patch, this.statusPatch(dto.status, dto.snoozedUntil));
    if (dto.priority) patch.priority = dto.priority;
    if (dto.assigneeId !== undefined) patch.assignee_id = dto.assigneeId;
    if (dto.teamId !== undefined) patch.team_id = dto.teamId;
    if (dto.needsHuman !== undefined) patch.needs_human = dto.needsHuman ? 1 : 0;
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable('conversations').set(patch).where('id', '=', id).execute();
      if (dto.tags) await this.writeTags(trx, id, dto.tags);
      await this.audit.record(actor, { action: 'conversation.updated', entityType: 'conversation', entityId: id, changes: dto }, trx);
    });
    if (dto.assigneeId && dto.assigneeId !== conv.assignee_id) {
      this.events.emit({ type: 'conversation.assigned', storeId: conv.store_id, conversationId: id, data: { assigneeId: dto.assigneeId, byId: actor.userId, by: actor.name } });
    }
    if (dto.assigneeId !== undefined && dto.assigneeId !== conv.assignee_id) {
      const name = dto.assigneeId
        ? (await this.db.selectFrom('users').select('display_name').where('id', '=', dto.assigneeId).executeTakeFirst())?.display_name
        : null;
      await this.event(id, name ? `${actor.name} assigned to ${name}` : `${actor.name} unassigned`);
    }
    const teamChanged = dto.teamId !== undefined && dto.teamId !== conv.team_id;
    if (teamChanged) await this.event(id, team ? `${actor.name} moved to team ${team.name}` : `${actor.name} removed the team`);
    // Handed to a team without an assignee: its online members take turns (when the team wants that).
    const assigneeAfter = dto.assigneeId !== undefined ? dto.assigneeId : conv.assignee_id;
    if (teamChanged && team && team.auto_assign === 1 && !assigneeAfter) {
      const agent = await this.assignment.pick(conv.store_id, team.id);
      if (agent) {
        await this.systemUpdate(id, { assignee_id: agent }, `Team ${team.name}`);
        const name = (await this.db.selectFrom('users').select('display_name').where('id', '=', agent).executeTakeFirst())?.display_name;
        await this.event(id, `Auto-assigned to ${name ?? 'an agent'} (team ${team.name})`);
      }
    }
    if (dto.status && dto.status !== conv.status) {
      await this.event(id, `${actor.name} set status to ${dto.status}`);
      this.events.emit({ type: 'conversation.status_changed', storeId: conv.store_id, conversationId: id, data: { from: conv.status, to: dto.status } });
    }
    this.events.emit({ type: 'conversation.updated', storeId: conv.store_id, conversationId: id });
    return this.get(id);
  }

  private async writeTags(trx: Executor, id: string, tags: string[]) {
    const clean = [...new Set(tags.map((t) => t.trim().toLowerCase().slice(0, 64)).filter(Boolean))];
    await trx.deleteFrom('conversation_tags').where('conversation_id', '=', id).execute();
    if (clean.length) await trx.insertInto('conversation_tags').values(clean.map((tag) => ({ conversation_id: id, tag }))).execute();
  }

  /** The same change on many conversations (inbox multi-select). Each goes through update(): audited, events, webhooks. */
  async bulk(actor: Actor, ids: string[], dto: { status?: ConversationStatus; assigneeId?: string | null; teamId?: string | null; priority?: string; addTags?: string[] }) {
    const unique = [...new Set(ids)];
    const results: Array<{ id: string; ok: boolean; error?: string }> = [];
    for (const id of unique) {
      try {
        const patch: Parameters<ConversationsService['update']>[2] = {};
        if (dto.status) patch.status = dto.status;
        if (dto.assigneeId !== undefined) patch.assigneeId = dto.assigneeId;
        if (dto.teamId !== undefined) patch.teamId = dto.teamId;
        if (dto.priority) patch.priority = dto.priority;
        if (dto.addTags?.length) {
          const cur = await this.db.selectFrom('conversation_tags').select('tag').where('conversation_id', '=', id).execute();
          patch.tags = [...cur.map((t) => t.tag), ...dto.addTags];
        }
        await this.update(actor, id, patch);
        results.push({ id, ok: true });
      } catch (e) {
        results.push({ id, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
    return { updated: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results };
  }

  async addTags(id: string, tags: string[]) {
    const clean = [...new Set(tags.map((t) => t.trim().toLowerCase().slice(0, 64)).filter(Boolean))];
    if (!clean.length) return;
    await this.db
      .insertInto('conversation_tags')
      .values(clean.map((tag) => ({ conversation_id: id, tag })))
      .onDuplicateKeyUpdate({ tag: sql`tag` })
      .execute();
  }

  /** System-side changes (automation, AI triage): no permission checks, audited as system. */
  async systemUpdate(id: string, patch: ConversationPatch, by = 'Automation') {
    const conv = await this.row(id);
    await this.db.updateTable('conversations').set({ ...patch, updated_at: new Date() }).where('id', '=', id).execute();
    this.events.emit({ type: 'conversation.updated', storeId: conv.store_id, conversationId: id });
    if (typeof patch.assignee_id === 'string' && patch.assignee_id !== conv.assignee_id) {
      this.events.emit({ type: 'conversation.assigned', storeId: conv.store_id, conversationId: id, data: { assigneeId: patch.assignee_id, byId: null, by } });
    }
  }

  /** Wake snoozed conversations whose time has come. */
  async unsnoozeDue() {
    const due = await this.db.selectFrom('conversations').select('id').where('status', '=', 'snoozed').where('snoozed_until', '<=', new Date()).limit(200).execute();
    for (const d of due) {
      await this.systemUpdate(d.id, { status: 'open', snoozed_until: null });
      await this.event(d.id, 'Snooze ended');
    }
    return due.length;
  }

  /** Merge `sourceId` into `targetId` (same customer and store): messages move, source is deleted. */
  async merge(actor: Actor, targetId: string, sourceId: string) {
    if (targetId === sourceId) throw invalid('Cannot merge a conversation into itself');
    const [target, source] = await Promise.all([this.row(targetId), this.row(sourceId)]);
    if (target.store_id !== source.store_id || target.customer_id !== source.customer_id) {
      throw conflict('Only conversations of the same customer can be merged');
    }
    await this.db.transaction().execute(async (trx) => {
      await trx.updateTable('messages').set({ conversation_id: targetId }).where('conversation_id', '=', sourceId).execute();
      await trx.updateTable('ai_runs').set({ conversation_id: targetId }).where('conversation_id', '=', sourceId).execute();
      await sql`INSERT IGNORE INTO conversation_tags (conversation_id, tag) SELECT ${targetId}, tag FROM conversation_tags WHERE conversation_id = ${sourceId}`.execute(trx);
      await trx.deleteFrom('conversations').where('id', '=', sourceId).execute();
      const agg = await trx
        .selectFrom('messages')
        .select([(eb) => eb.fn.countAll<number>().as('n'), (eb) => eb.fn.max('created_at').as('last')])
        .where('conversation_id', '=', targetId)
        .where('kind', '=', 'message')
        .executeTakeFirstOrThrow();
      await trx
        .updateTable('conversations')
        .set({ message_count: Number(agg.n), last_message_at: (agg.last as Date | null) ?? target.last_message_at, updated_at: new Date() })
        .where('id', '=', targetId)
        .execute();
      await this.audit.record(actor, { action: 'conversation.merged', entityType: 'conversation', entityId: targetId, changes: { mergedFrom: sourceId } }, trx);
    });
    await this.event(targetId, `${actor.name} merged conversation #${source.number} into this one`);
    return this.get(targetId);
  }

}
