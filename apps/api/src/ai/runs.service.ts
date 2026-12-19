import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database } from '../db/database.js';
import type { AiRunRow } from '../db/schema.js';
import { notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import type { Page } from '../common/pagination.js';

export type AiPurpose = 'classify' | 'reply' | 'embed' | 'translate' | 'test' | 'summarize' | 'rewrite' | 'draft_article';
/**
 * What happened to the AI output:
 * classified / embedded / translated / tested: utility runs
 * auto_sent: tier A answer sent without a human
 * draft: waiting for an agent; then sent_as_is / edited / discarded
 * handoff: AI could not answer safely, handed to a human
 * skipped: AI chose not to answer (e.g. greeting needs no reply)
 * error: the provider failed
 */
export type Disposition = 'classified' | 'embedded' | 'translated' | 'tested' | 'summarized' | 'rewritten' | 'drafted' | 'auto_sent' | 'draft' | 'sent_as_is' | 'edited' | 'discarded' | 'handoff' | 'skipped' | 'error';

export interface RunInput {
  storeId: string;
  conversationId?: string | null;
  messageId?: string | null;
  purpose: AiPurpose;
  model: string;
  intent?: string | null;
  confidence?: number | null;
  tier?: string | null;
  inputSummary?: string | null;
  context?: unknown;
  toolCalls?: unknown;
  output?: string | null;
  citations?: string[];
  promptTokens: number;
  completionTokens: number;
  cost: number;
  latencyMs?: number;
  disposition: Disposition;
  error?: string | null;
}

export function runView(r: AiRunRow) {
  return {
    id: r.id,
    storeId: r.store_id,
    conversationId: r.conversation_id,
    messageId: r.message_id,
    purpose: r.purpose,
    model: r.model,
    intent: r.intent,
    confidence: r.confidence === null ? null : Number(r.confidence),
    tier: r.tier,
    inputSummary: r.input_summary,
    context: parseJson(r.context, null),
    toolCalls: parseJson(r.tool_calls, []),
    output: r.output,
    citations: parseJson<string[]>(r.citations, []),
    promptTokens: r.prompt_tokens,
    completionTokens: r.completion_tokens,
    cost: Number(r.cost),
    latencyMs: r.latency_ms,
    disposition: r.disposition,
    error: r.error,
    createdAt: r.created_at,
  };
}

/** AiRun audit: every model call is recorded (context, tools, tokens, cost, outcome). */
@Injectable()
export class AiRunsService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async record(r: RunInput): Promise<string> {
    const id = newId();
    const now = new Date();
    await this.db
      .insertInto('ai_runs')
      .values({
        id,
        store_id: r.storeId,
        conversation_id: r.conversationId ?? null,
        message_id: r.messageId ?? null,
        purpose: r.purpose,
        model: r.model.slice(0, 128),
        intent: r.intent ?? null,
        confidence: r.confidence ?? null,
        tier: r.tier ?? null,
        input_summary: r.inputSummary?.slice(0, 2000) ?? null,
        context: r.context === undefined ? null : JSON.stringify(r.context),
        tool_calls: r.toolCalls === undefined ? null : JSON.stringify(r.toolCalls),
        output: r.output?.slice(0, 100_000) ?? null,
        citations: r.citations ? JSON.stringify(r.citations) : null,
        prompt_tokens: r.promptTokens,
        completion_tokens: r.completionTokens,
        cost: r.cost,
        latency_ms: r.latencyMs ?? null,
        disposition: r.disposition,
        error: r.error?.slice(0, 4000) ?? null,
        created_at: now,
        updated_at: now,
      })
      .execute();
    return id;
  }

  async setDisposition(id: string, disposition: Disposition) {
    await this.db.updateTable('ai_runs').set({ disposition, updated_at: new Date() }).where('id', '=', id).execute();
  }

  async get(id: string) {
    const r = await this.db.selectFrom('ai_runs').selectAll().where('id', '=', id).executeTakeFirst();
    if (!r) throw notFound('AI run');
    return runView(r);
  }

  async list(q: { page: number; pageSize: number; storeId?: string; storeIds?: string[]; conversationId?: string; purpose?: string; disposition?: string }): Promise<Page<unknown>> {
    let query = this.db.selectFrom('ai_runs');
    if (q.storeId) query = query.where('store_id', '=', q.storeId);
    if (q.storeIds) query = query.where('store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    if (q.conversationId) query = query.where('conversation_id', '=', q.conversationId);
    if (q.purpose) query = query.where('purpose', '=', q.purpose);
    if (q.disposition) query = query.where('disposition', '=', q.disposition);
    const [rows, count] = await Promise.all([
      query.selectAll().orderBy('created_at', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
    ]);
    return { data: rows.map(runView), page: q.page, pageSize: q.pageSize, total: Number(count.n) };
  }

  /** Usage dashboard: per day tokens/cost, dispositions, auto-resolution rate. */
  async usage(q: { storeId?: string; storeIds?: string[]; from: Date; to: Date }) {
    const where = (qb: any) => {
      let x = qb.where('created_at', '>=', q.from).where('created_at', '<', q.to);
      if (q.storeId) x = x.where('store_id', '=', q.storeId);
      if (q.storeIds) x = x.where('store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
      return x;
    };
    const daily = await where(this.db.selectFrom('ai_runs'))
      .select([
        sql<string>`DATE_FORMAT(created_at, '%Y-%m-%d')`.as('day'),
        (eb: any) => eb.fn.sum('prompt_tokens').as('prompt'),
        (eb: any) => eb.fn.sum('completion_tokens').as('completion'),
        (eb: any) => eb.fn.sum('cost').as('cost'),
        (eb: any) => eb.fn.countAll().as('runs'),
      ])
      .groupBy(sql`DATE_FORMAT(created_at, '%Y-%m-%d')`)
      .orderBy('day')
      .execute();
    const dispositions = await where(this.db.selectFrom('ai_runs'))
      .select(['disposition', (eb: any) => eb.fn.countAll().as('n')])
      .where('purpose', '=', 'reply')
      .groupBy('disposition')
      .execute();
    const byModel = await where(this.db.selectFrom('ai_runs'))
      .select(['model', (eb: any) => eb.fn.sum('prompt_tokens').as('prompt'), (eb: any) => eb.fn.sum('completion_tokens').as('completion'), (eb: any) => eb.fn.sum('cost').as('cost')])
      .groupBy('model')
      .execute();
    const byIntent = await where(this.db.selectFrom('ai_runs'))
      .select(['intent', 'tier', (eb: any) => eb.fn.countAll().as('n')])
      .where('purpose', '=', 'classify')
      .groupBy(['intent', 'tier'])
      .execute();
    const d = Object.fromEntries(dispositions.map((r: any) => [r.disposition, Number(r.n)]));
    const replies = Object.values(d).reduce((a: number, b) => a + Number(b), 0);
    const totals = daily.reduce(
      (t: any, r: any) => ({ prompt: t.prompt + Number(r.prompt ?? 0), completion: t.completion + Number(r.completion ?? 0), cost: t.cost + Number(r.cost ?? 0), runs: t.runs + Number(r.runs) }),
      { prompt: 0, completion: 0, cost: 0, runs: 0 },
    );
    return {
      from: q.from,
      to: q.to,
      totals: { ...totals, cost: Math.round(totals.cost * 10000) / 10000 },
      daily: daily.map((r: any) => ({ day: r.day, promptTokens: Number(r.prompt ?? 0), completionTokens: Number(r.completion ?? 0), cost: Number(r.cost ?? 0), runs: Number(r.runs) })),
      byModel: byModel.map((r: any) => ({ model: r.model, promptTokens: Number(r.prompt ?? 0), completionTokens: Number(r.completion ?? 0), cost: Number(r.cost ?? 0) })),
      byIntent: byIntent.map((r: any) => ({ intent: r.intent, tier: r.tier, count: Number(r.n) })),
      replies: {
        total: replies,
        dispositions: d,
        /** Share of AI replies that went out without a human. */
        autoResolvedRate: replies ? Math.round(((d.auto_sent ?? 0) / replies) * 1000) / 10 : 0,
        /** Share of drafts agents sent unchanged. */
        draftAcceptedRate: (d.sent_as_is ?? 0) + (d.edited ?? 0) ? Math.round(((d.sent_as_is ?? 0) / ((d.sent_as_is ?? 0) + (d.edited ?? 0))) * 1000) / 10 : 0,
      },
    };
  }

  /** Raw rows for CSV export (no prompt/output text). */
  async exportRange(q: { storeId?: string; storeIds?: string[]; from: Date; to: Date }) {
    let query = this.db
      .selectFrom('ai_runs')
      .select(['created_at', 'store_id', 'conversation_id', 'purpose', 'model', 'intent', 'tier', 'confidence', 'disposition', 'prompt_tokens', 'completion_tokens', 'cost', 'latency_ms', 'error'])
      .where('created_at', '>=', q.from)
      .where('created_at', '<', q.to)
      .orderBy('created_at')
      .limit(100_000);
    if (q.storeId) query = query.where('store_id', '=', q.storeId);
    if (q.storeIds) query = query.where('store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    return query.execute();
  }

  /**
   * AI trust centre: what the AI actually did in the last 30 days, and the
   * most recent auto-sent replies so each one can be traced to its run.
   */
  async trustStats(storeId: string) {
    const from = new Date(Date.now() - 30 * 86400_000);
    const rows = await this.db
      .selectFrom('ai_runs')
      .select(['disposition', (eb) => eb.fn.countAll<number>().as('n')])
      .where('store_id', '=', storeId)
      .where('purpose', '=', 'reply')
      .where('created_at', '>=', from)
      .groupBy('disposition')
      .execute();
    const d = Object.fromEntries(rows.map((r) => [r.disposition, Number(r.n)]));
    const recent = async (disposition: string) =>
      (
        await this.db
          .selectFrom('ai_runs')
          .select(['id', 'conversation_id', 'intent', 'tier', 'output', 'citations', 'error', 'created_at'])
          .where('store_id', '=', storeId)
          .where('purpose', '=', 'reply')
          .where('disposition', '=', disposition)
          .orderBy('created_at', 'desc')
          .limit(10)
          .execute()
      ).map((r) => ({
        id: r.id,
        conversationId: r.conversation_id,
        intent: r.intent,
        tier: r.tier,
        excerpt: (r.output ?? '').slice(0, 200),
        citations: parseJson<string[]>(r.citations, []),
        error: r.error,
        createdAt: r.created_at,
      }));
    return {
      windowDays: 30,
      counts: {
        autoSent: d.auto_sent ?? 0,
        drafts: (d.draft ?? 0) + (d.sent_as_is ?? 0) + (d.edited ?? 0) + (d.discarded ?? 0),
        sentAsIs: d.sent_as_is ?? 0,
        edited: d.edited ?? 0,
        discarded: d.discarded ?? 0,
        handoffs: d.handoff ?? 0,
        skipped: d.skipped ?? 0,
        errors: d.error ?? 0,
        total: Object.values(d).reduce((a, b) => a + b, 0),
      },
      recentAutoSent: await recent('auto_sent'),
      recentHandoffs: await recent('handoff'),
    };
  }

  /** Cost of one conversation (sidebar). */
  async conversationCost(conversationId: string) {
    const r = await this.db
      .selectFrom('ai_runs')
      .select([(eb) => eb.fn.sum<number>('prompt_tokens').as('p'), (eb) => eb.fn.sum<number>('completion_tokens').as('c'), (eb) => eb.fn.sum<number>('cost').as('cost'), (eb) => eb.fn.countAll<number>().as('n')])
      .where('conversation_id', '=', conversationId)
      .executeTakeFirstOrThrow();
    return { runs: Number(r.n), promptTokens: Number(r.p ?? 0), completionTokens: Number(r.c ?? 0), cost: Number(r.cost ?? 0) };
  }
}
