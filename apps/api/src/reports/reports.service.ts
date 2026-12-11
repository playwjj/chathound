import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database } from '../db/database.js';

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

  async team(q: { storeId?: string; from: Date; to: Date }) {
    let convQ = this.db
      .selectFrom('conversations')
      .innerJoin('channels', 'channels.id', 'conversations.channel_id')
      .select(['conversations.id', 'conversations.assignee_id', 'conversations.created_at', 'conversations.first_response_at', 'conversations.resolved_at', 'conversations.status', 'conversations.sla_breached_at', 'channels.kind'])
      .where('conversations.created_at', '>=', q.from)
      .where('conversations.created_at', '<', q.to);
    if (q.storeId) convQ = convQ.where('conversations.store_id', '=', q.storeId);
    const convs = await convQ.execute();

    // First outbound message per conversation decides who answered first (agent or AI).
    const ids = convs.map((c) => c.id);
    const firstReplies = ids.length
      ? (
          await sql<{ conversation_id: string; sender_type: string }>`
            SELECT m.conversation_id, m.sender_type FROM messages m
            JOIN (SELECT conversation_id, MIN(created_at) AS t FROM messages
                  WHERE direction = 'out' AND kind = 'message' AND sender_type <> 'system' AND conversation_id IN (${sql.join(ids)})
                  GROUP BY conversation_id) f
              ON f.conversation_id = m.conversation_id AND f.t = m.created_at
            WHERE m.direction = 'out' AND m.kind = 'message'`.execute(this.db)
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
    const replies = await replyQ.execute();

    let csatQ = this.db.selectFrom('csat_surveys').select(['assignee_id', 'rating']).where('status', '=', 'answered').where('responded_at', '>=', q.from).where('responded_at', '<', q.to);
    if (q.storeId) csatQ = csatQ.where('store_id', '=', q.storeId);
    const ratings = await csatQ.execute();
    let sentQ = this.db.selectFrom('csat_surveys').select((eb) => eb.fn.countAll<number>().as('n')).where('sent_at', '>=', q.from).where('sent_at', '<', q.to);
    if (q.storeId) sentQ = sentQ.where('store_id', '=', q.storeId);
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

  async csatComments(q: { storeId?: string; from: Date; to: Date }) {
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
    return (await query.execute()).map((r) => ({ rating: r.rating, comment: r.comment, respondedAt: r.responded_at, conversationId: r.conversation_id, number: r.number, agent: r.display_name }));
  }
}
