import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database } from '../db/database.js';
import { parseJson } from '../common/json.js';
import { TIER_A_INTENTS } from '../ai/guardrails.js';

/** Evidence needed before suggesting auto-replies for a tier A intent. */
export const READY_MIN_REVIEWED = 20;
export const READY_MIN_ACCEPTANCE = 0.9;

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

/** Team performance: volume, response and resolution times, per agent, AI share, CSAT. */
@Injectable()
export class ReportsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async team(q: { storeId?: string; storeIds?: string[]; teamId?: string; from: Date; to: Date }) {
    let convQ = this.db
      .selectFrom('conversations')
      .innerJoin('channels', 'channels.id', 'conversations.channel_id')
      .select(['conversations.id', 'conversations.assignee_id', 'conversations.created_at', 'conversations.first_response_at', 'conversations.resolved_at', 'conversations.status', 'conversations.sla_breached_at', 'conversations.team_id', 'channels.kind'])
      .where('conversations.created_at', '>=', q.from)
      .where('conversations.created_at', '<', q.to);
    if (q.storeId) convQ = convQ.where('conversations.store_id', '=', q.storeId);
    if (q.storeIds) convQ = convQ.where('conversations.store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    if (q.teamId) convQ = convQ.where('conversations.team_id', '=', q.teamId);
    const convs = await convQ.execute();

    // First outbound message per conversation decides who answered first (agent or AI).
    // Joined from the same filtered conversations (no id list); the MIN uses the (conversation_id, created_at) index.
    const firstReplies = convs.length
      ? (
          await sql<{ conversation_id: string; sender_type: string }>`
            SELECT m.conversation_id, m.sender_type FROM conversations c
            JOIN messages m ON m.conversation_id = c.id
            WHERE c.created_at >= ${q.from} AND c.created_at < ${q.to}
              ${q.storeId ? sql`AND c.store_id = ${q.storeId}` : sql``}
              ${q.storeIds ? sql`AND c.store_id IN (${sql.join(q.storeIds.length ? q.storeIds : ['-'])})` : sql``}
              ${q.teamId ? sql`AND c.team_id = ${q.teamId}` : sql``}
              AND m.direction = 'out' AND m.kind = 'message' AND m.sender_type <> 'system'
              AND m.created_at = (SELECT MIN(m2.created_at) FROM messages m2
                                  WHERE m2.conversation_id = c.id AND m2.direction = 'out' AND m2.kind = 'message' AND m2.sender_type <> 'system')`.execute(this.db)
        ).rows
      : [];
    const firstBy = new Map(firstReplies.map((r) => [r.conversation_id, r.sender_type]));

    let replyQ = this.db
      .selectFrom('messages')
      .innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
      .select(['messages.sender_id', 'messages.sender_type', (eb) => eb.fn.countAll<number>().as('n')])
      .where('messages.direction', '=', 'out')
      .where('messages.kind', '=', 'message')
      .where('messages.created_at', '>=', q.from)
      .where('messages.created_at', '<', q.to)
      .groupBy(['messages.sender_id', 'messages.sender_type']);
    if (q.storeId) replyQ = replyQ.where('conversations.store_id', '=', q.storeId);
    if (q.storeIds) replyQ = replyQ.where('conversations.store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    if (q.teamId) replyQ = replyQ.where('conversations.team_id', '=', q.teamId);
    const replies = await replyQ.execute();

    let csatQ = this.db.selectFrom('csat_surveys').select(['assignee_id', 'rating']).where('status', '=', 'answered').where('responded_at', '>=', q.from).where('responded_at', '<', q.to);
    if (q.storeId) csatQ = csatQ.where('store_id', '=', q.storeId);
    if (q.teamId) csatQ = csatQ.where('conversation_id', 'in', this.db.selectFrom('conversations').select('id').where('team_id', '=', q.teamId));
    if (q.storeIds) csatQ = csatQ.where('store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    const ratings = await csatQ.execute();
    let sentQ = this.db.selectFrom('csat_surveys').select((eb) => eb.fn.countAll<number>().as('n')).where('sent_at', '>=', q.from).where('sent_at', '<', q.to);
    if (q.storeId) sentQ = sentQ.where('store_id', '=', q.storeId);
    if (q.storeIds) sentQ = sentQ.where('store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    const surveysSent = Number((await sentQ.executeTakeFirstOrThrow()).n);

    const users = await this.db.selectFrom('users').select(['id', 'display_name']).execute();
    const minutes = (a: Date, b: Date) => Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000));
    const frt = convs.filter((c) => c.first_response_at).map((c) => minutes(c.created_at, c.first_response_at!));
    const ttr = convs.filter((c) => c.resolved_at).map((c) => minutes(c.created_at, c.resolved_at!));
    const answered = convs.filter((c) => firstBy.has(c.id));
    const aiFirst = answered.filter((c) => firstBy.get(c.id) === 'ai_auto').length;
    const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);

    const days = new Map<string, { created: number; resolved: number }>();
    for (const c of convs) {
      const d = c.created_at.toISOString().slice(0, 10);
      const row = days.get(d) ?? { created: 0, resolved: 0 };
      row.created++;
      if (c.resolved_at) row.resolved++;
      days.set(d, row);
    }

    const agentIds = new Set<string>([...convs.map((c) => c.assignee_id).filter((x): x is string => !!x), ...replies.filter((r) => r.sender_id && r.sender_type !== 'ai_auto').map((r) => r.sender_id!)]);
    const agents = [...agentIds].map((id) => {
      const mine = convs.filter((c) => c.assignee_id === id);
      const myRatings = ratings.filter((r) => r.assignee_id === id).map((r) => r.rating!);
      return {
        id,
        name: users.find((u) => u.id === id)?.display_name ?? id,
        assigned: mine.length,
        resolved: mine.filter((c) => c.status === 'resolved').length,
        replies: replies.filter((r) => r.sender_id === id && r.sender_type !== 'ai_auto').reduce((a, r) => a + Number(r.n), 0),
        aiAssistedReplies: replies.filter((r) => r.sender_id === id && r.sender_type === 'ai_assisted').reduce((a, r) => a + Number(r.n), 0),
        medianFirstResponseMinutes: median(mine.filter((c) => c.first_response_at).map((c) => minutes(c.created_at, c.first_response_at!))),
        csat: { responses: myRatings.length, average: avg(myRatings) },
      };
    });
    agents.sort((a, b) => b.replies - a.replies);

    return {
      from: q.from,
      to: q.to,
      conversations: {
        created: convs.length,
        resolved: convs.filter((c) => c.status === 'resolved').length,
        byChannel: Object.fromEntries(['email', 'widget'].map((k) => [k, convs.filter((c) => c.kind === k).length])),
        medianFirstResponseMinutes: median(frt),
        medianResolutionMinutes: median(ttr),
        /** Share of answered conversations whose first answer was an AI auto-reply. */
        aiFirstResponseRate: answered.length ? Math.round((aiFirst / answered.length) * 1000) / 10 : 0,
        /** Conversations whose reply wait went past the SLA at least once. */
        slaBreached: convs.filter((c) => c.sla_breached_at).length,
        /** Created and resolved per team (null = no team). */
        byTeam: [...new Set(convs.map((c) => c.team_id))].map((teamId) => ({
          teamId,
          created: convs.filter((c) => c.team_id === teamId).length,
          resolved: convs.filter((c) => c.team_id === teamId && c.status === 'resolved').length,
        })),
      },
      daily: [...days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([day, v]) => ({ day, ...v })),
      agents,
      csat: {
        sent: surveysSent,
        responses: ratings.length,
        average: avg(ratings.map((r) => r.rating!)),
        /** Share of 4-5 ratings. */
        satisfiedRate: ratings.length ? Math.round((ratings.filter((r) => r.rating! >= 4).length / ratings.length) * 1000) / 10 : null,
        distribution: Object.fromEntries([1, 2, 3, 4, 5].map((n) => [n, ratings.filter((r) => r.rating === n).length])),
      },
    };
  }

  /**
   * AI quality from the run audit: per intent how drafts fared with agents,
   * and the questions the AI could not answer for lack of knowledge.
   */
  async aiQuality(q: { storeId?: string; storeIds?: string[]; from: Date; to: Date }) {
    let runsQ = this.db
      .selectFrom('ai_runs')
      .select(['intent', 'tier', 'disposition', 'tool_calls', 'input_summary', 'conversation_id', 'error', 'created_at'])
      .where('purpose', '=', 'reply')
      .where('created_at', '>=', q.from)
      .where('created_at', '<', q.to)
      .orderBy('created_at', 'desc')
      .limit(5000);
    if (q.storeId) runsQ = runsQ.where('store_id', '=', q.storeId);
    if (q.storeIds) runsQ = runsQ.where('store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    const runs = await runsQ.execute();

    const byIntent = new Map<string, Record<string, number>>();
    for (const r of runs) {
      const k = r.intent ?? 'unclassified';
      const row = byIntent.get(k) ?? {};
      row[r.disposition] = (row[r.disposition] ?? 0) + 1;
      row.total = (row.total ?? 0) + 1;
      byIntent.set(k, row);
    }
    const intents = [...byIntent.entries()]
      .map(([intent, d]) => {
        const reviewed = (d.sent_as_is ?? 0) + (d.edited ?? 0) + (d.discarded ?? 0);
        const acceptance = reviewed ? (d.sent_as_is ?? 0) / reviewed : null;
        const tierA = TIER_A_INTENTS.includes(intent as never);
        return {
          intent,
          tierA,
          total: d.total ?? 0,
          autoSent: d.auto_sent ?? 0,
          sentAsIs: d.sent_as_is ?? 0,
          edited: d.edited ?? 0,
          discarded: d.discarded ?? 0,
          handoff: d.handoff ?? 0,
          waiting: d.draft ?? 0,
          errors: d.error ?? 0,
          reviewed,
          acceptanceRate: acceptance === null ? null : Math.round(acceptance * 1000) / 10,
          /** Tier A only: enough reviewed drafts accepted unchanged to suggest auto-replies. */
          autoReplyReadiness: !tierA ? null : reviewed < READY_MIN_REVIEWED ? 'collecting' : (acceptance ?? 0) >= READY_MIN_ACCEPTANCE ? 'ready' : 'not_ready',
        };
      })
      .sort((a, b) => b.total - a.total);

    // Knowledge gaps: the AI looked things up and found nothing, or handed over for lack of a source.
    const gaps = new Map<string, { question: string; count: number; intent: string | null; conversationId: string | null; lastAt: Date }>();
    for (const r of runs) {
      const calls = parseJson<Array<{ name: string; sources: string[] }>>(r.tool_calls, []);
      const searches = calls.filter((c) => c.name === 'search_knowledge' || c.name === 'search_products');
      const emptySearch = searches.length > 0 && searches.every((c) => !c.sources?.length);
      const noSourceHandoff = r.disposition === 'handoff' && !calls.some((c) => c.sources?.length);
      if (!emptySearch && !noSourceHandoff) continue;
      if (calls.some((c) => c.name === 'get_order' || c.name === 'list_customer_orders')) continue; // order lookups are not knowledge gaps
      const question = (r.input_summary ?? '').trim();
      if (!question) continue;
      const key = question.toLowerCase().replace(/\s+/g, ' ').replace(/[^\p{L}\p{N} ]/gu, '').slice(0, 80);
      const g = gaps.get(key);
      if (g) {
        g.count++;
        if (r.created_at > g.lastAt) Object.assign(g, { lastAt: r.created_at, conversationId: r.conversation_id });
      } else gaps.set(key, { question: question.slice(0, 300), count: 1, intent: r.intent, conversationId: r.conversation_id, lastAt: r.created_at });
    }
    return {
      from: q.from,
      to: q.to,
      thresholds: { minReviewed: READY_MIN_REVIEWED, minAcceptance: READY_MIN_ACCEPTANCE * 100 },
      intents,
      gaps: [...gaps.values()].sort((a, b) => b.count - a.count || b.lastAt.getTime() - a.lastAt.getTime()).slice(0, 30),
    };
  }

  async csatComments(q: { storeId?: string; storeIds?: string[]; from: Date; to: Date }) {
    let query = this.db
      .selectFrom('csat_surveys')
      .innerJoin('conversations', 'conversations.id', 'csat_surveys.conversation_id')
      .leftJoin('users', 'users.id', 'csat_surveys.assignee_id')
      .select(['csat_surveys.rating', 'csat_surveys.comment', 'csat_surveys.responded_at', 'conversations.id as conversation_id', 'conversations.number', 'users.display_name'])
      .where('csat_surveys.status', '=', 'answered')
      .where('csat_surveys.responded_at', '>=', q.from)
      .where('csat_surveys.responded_at', '<', q.to)
      .orderBy('csat_surveys.responded_at', 'desc')
      .limit(100);
    if (q.storeId) query = query.where('csat_surveys.store_id', '=', q.storeId);
    if (q.storeIds) query = query.where('csat_surveys.store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    return (await query.execute()).map((r) => ({ rating: r.rating, comment: r.comment, respondedAt: r.responded_at, conversationId: r.conversation_id, number: r.number, agent: r.display_name }));
  }
}
