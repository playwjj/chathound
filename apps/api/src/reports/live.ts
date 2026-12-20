import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';

const OPEN = ['open', 'pending'];

/** Midnight today in a time zone, as an instant. */
export function startOfDay(timeZone: string, now = new Date()): Date {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
        .formatToParts(now)
        .map((p) => [p.type, p.value]),
    );
    const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
    const offset = asUtc - Math.floor(now.getTime() / 1000) * 1000;
    return new Date(Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!) - offset);
  } catch {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  }
}

function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

/** Right now: who is working, what is waiting, what is about to be late, and today's totals. */
@Injectable()
export class LiveReportService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async live(scope: { storeId?: string; storeIds?: string[] }, now = new Date()) {
    const stores = scope.storeId ? [scope.storeId] : scope.storeIds;
    const inScope = <T extends { where: (...a: any[]) => T }>(q: T, col = 'conversations.store_id'): T => (stores ? q.where(col, 'in', stores.length ? stores : ['-']) : q);
    // "Today" in the stores' time zone; several stores in different zones fall back to UTC (the page says which).
    let zq = this.db.selectFrom('stores').select('timezone').distinct();
    if (stores) zq = zq.where('id', 'in', stores.length ? stores : ['-']);
    const zones = (await zq.limit(2).execute()).map((z) => z.timezone).filter(Boolean);
    const tz = zones.length === 1 ? zones[0]! : 'UTC';
    const since = startOfDay(tz, now);

    const convs = () => inScope(this.db.selectFrom('conversations'));
    const count = async (q: any) => Number((await q.select((eb: any) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);

    const [unassigned, needsHuman, waiting, breached, dueSoon, created, resolved, firstResponses] = await Promise.all([
      count(convs().where('status', '=', 'open').where('assignee_id', 'is', null)),
      count(convs().where('status', 'in', OPEN).where('needs_human', '=', 1)),
      // Waiting on us: open, and the customer wrote last.
      convs()
        .select((eb) => [eb.fn.countAll<number>().as('n'), eb.fn.min('last_customer_message_at').as('oldest')])
        .where('status', '=', 'open')
        .where('last_customer_message_at', 'is not', null)
        .whereRef('last_customer_message_at', '>=', 'last_message_at')
        .executeTakeFirstOrThrow(),
      // Overdue now: a reply is due and the time has passed (whether or not the SLA job has stamped it yet).
      // sla_breached_at alone is the last breach and stays set after the conversation is answered.
      count(convs().where('status', 'in', OPEN).where('sla_due_at', 'is not', null).where('sla_due_at', '<=', now)),
      count(convs().where('status', 'in', OPEN).where('sla_due_at', '>', now).where('sla_due_at', '<=', new Date(now.getTime() + 30 * 60_000))),
      count(convs().where('created_at', '>=', since)),
      count(convs().where('status', '=', 'resolved').where('resolved_at', '>=', since)),
      convs().select(['created_at', 'first_response_at']).where('created_at', '>=', since).where('first_response_at', 'is not', null).limit(5000).execute(),
    ]);

    const replies = await inScope(this.db.selectFrom('messages').innerJoin('conversations', 'conversations.id', 'messages.conversation_id'))
      .select(['messages.sender_type', 'messages.sender_id', (eb) => eb.fn.countAll<number>().as('n')])
      .where('messages.created_at', '>=', since)
      .where('messages.direction', '=', 'out')
      .where('messages.kind', '=', 'message')
      // Replies only: system messages (survey invitations and the like) are not replies.
      // ai_assisted is an AI draft a person sent, so it counts as that person's reply.
      .where('messages.sender_type', 'in', ['agent', 'ai_assisted', 'ai_auto'])
      .groupBy(['messages.sender_type', 'messages.sender_id'])
      .execute();
    const aiAuto = replies.filter((r) => r.sender_type === 'ai_auto').reduce((s, r) => s + Number(r.n), 0);
    const byAgents = replies.filter((r) => r.sender_type !== 'ai_auto').reduce((s, r) => s + Number(r.n), 0);

    // Agents: everyone with access to these stores (no store list means all stores).
    let users = this.db.selectFrom('users').select(['id', 'display_name', 'availability']).where('is_active', '=', 1);
    if (stores) {
      users = users.where((eb) =>
        eb.or([
          eb.not(eb.exists(eb.selectFrom('user_stores').select('user_id').whereRef('user_stores.user_id', '=', 'users.id'))),
          eb.exists(eb.selectFrom('user_stores').select('user_id').whereRef('user_stores.user_id', '=', 'users.id').where('user_stores.store_id', 'in', stores.length ? stores : ['-'])),
        ]),
      );
    }
    const [people, active, load] = await Promise.all([
      users.orderBy('display_name').execute(),
      this.db.selectFrom('sessions').select('user_id').distinct().where('last_seen_at', '>=', new Date(now.getTime() - 10 * 60_000)).where('expires_at', '>', now).execute(),
      convs().select(['assignee_id', (eb) => eb.fn.countAll<number>().as('n')]).where('status', 'in', OPEN).where('assignee_id', 'is not', null).groupBy('assignee_id').execute(),
    ]);
    const activeIds = new Set(active.map((a) => a.user_id));
    const agents = people.map((u) => ({
      id: u.id,
      name: u.display_name,
      availability: u.availability,
      active: activeIds.has(u.id),
      open: Number(load.find((l) => l.assignee_id === u.id)?.n ?? 0),
      repliesToday: replies.filter((r) => r.sender_id === u.id && r.sender_type !== 'ai_auto').reduce((s, r) => s + Number(r.n), 0),
    }));

    const oldest = waiting.oldest ? new Date(waiting.oldest as unknown as string) : null;
    return {
      at: now,
      since,
      timezone: tz,
      agents,
      queue: { unassigned, needsHuman, waiting: Number(waiting.n), oldestWaitingMinutes: oldest ? Math.max(0, Math.round((now.getTime() - oldest.getTime()) / 60_000)) : null },
      sla: { breached, dueSoon },
      today: {
        created,
        resolved,
        aiAutoReplies: aiAuto,
        agentReplies: byAgents,
        aiShare: aiAuto + byAgents ? Math.round((aiAuto / (aiAuto + byAgents)) * 100) / 100 : null,
        medianFirstResponseMinutes: median(firstResponses.map((r) => Math.round((new Date(r.first_response_at!).getTime() - new Date(r.created_at).getTime()) / 60_000))),
      },
    };
  }
}
