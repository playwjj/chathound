import { Inject, Injectable } from '@nestjs/common';
import { CommerceService } from '../commerce/commerce.service.js';
import type { OrderView } from '../commerce/order-view.js';
import { ShipmentService, type ShipmentStatus } from '../commerce/shipments.js';
import { notFound } from '../common/errors.js';
import { parseJson } from '../common/json.js';
import { DATABASE, type Database } from '../db/database.js';
import { HelpCenterService } from '../help/help.service.js';
import { excerpt } from '../help/markdown.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';

export type AlertKind =
  | 'delivered_but_asking'
  | 'shipment_problem'
  | 'shipment_stalled'
  | 'not_shipped'
  | 'order_cancelled'
  | 'order_refunded'
  | 'order_partially_refunded'
  | 'repeat_contact'
  | 'low_csat'
  | 'sla_due'
  | 'sla_breached';

export interface CopilotAlert {
  kind: AlertKind;
  severity: 'warning' | 'info';
  orderNumber?: string;
  trackingNumber?: string;
  /** Numbers and dates the console puts into the sentence (days, minutes, rating, a date). */
  data: Record<string, string | number | null>;
}

const DAY = 86400_000;
/** Intents (or wording) that mean "where is my parcel". */
const WHERE_INTENTS = new Set(['order_status', 'order_tracking', 'delivery_promise']);
const WHERE_WORDS = /where|track|arriv|deliver|parcel|package|shipping|shipped|物流|快递|包裹|到哪|发货|签收|没收到/i;
const STOP = new Set(['the', 'and', 'for', 'you', 'your', 'with', 'this', 'that', 'have', 'has', 'are', 'was', 'can', 'not', 'but', 'please', 'thanks', 'thank', 'hello', 'from', 'what', 'when', 'how', 'will', 'would', 'could', 'there', 'they', 'them', 'our', 'out', 'get', 'got', 'just', 'any', 'all']);

/** Lowercased words (3+ letters, no stop words) and CJK character pairs. */
export function terms(text: string): Set<string> {
  const lower = text.toLowerCase();
  const words = (lower.match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !STOP.has(w)).map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w));
  const cjk = lower.match(/[一-鿿]+/g) ?? [];
  const pairs = cjk.flatMap((run) => (run.length === 1 ? [run] : Array.from({ length: run.length - 1 }, (_, i) => run.slice(i, i + 2))));
  return new Set([...words, ...pairs]);
}

/** How well a canned response fits the customer's message (name and tags count more than the body). */
export function macroScore(message: Set<string>, intent: string | null, macro: { name: string; body: string; tags: string[] }): number {
  let score = 0;
  const strong = terms(`${macro.name} ${macro.tags.join(' ')}`);
  const body = terms(macro.body.replace(/\{\{[^}]*\}\}/g, ' '));
  for (const t of message) {
    if (strong.has(t)) score += 3;
    else if (body.has(t)) score += 1;
  }
  if (intent && macro.tags.some((tag) => tag.toLowerCase() === intent)) score += 5;
  return score;
}

/**
 * The "next step" panel: order alerts, conversation hints, canned responses
 * and articles that fit the customer's latest message. Rules and retrieval
 * only — no model call, no cost, nothing is done on the agent's behalf.
 */
@Injectable()
export class CopilotService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly commerce: CommerceService,
    private readonly shipments: ShipmentService,
    private readonly knowledge: KnowledgeService,
    private readonly help: HelpCenterService,
  ) {}

  async suggest(conversationId: string, now = new Date()) {
    const conv = await this.db.selectFrom('conversations').selectAll().where('id', '=', conversationId).executeTakeFirst();
    if (!conv) throw notFound('Conversation');
    const last = await this.db
      .selectFrom('messages')
      .select(['body_text'])
      .where('conversation_id', '=', conversationId)
      .where('direction', '=', 'in')
      .where('kind', '=', 'message')
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    const message = (last?.body_text ?? conv.subject ?? '').slice(0, 2000);
    const [orderAlerts, hints, macros, articles] = await Promise.all([
      this.orderAlerts(conv.store_id, conv.customer_id, conv.intent, message, now),
      this.hints(conv, now),
      this.macros(conv.store_id, conv.intent, message),
      this.articles(conv.store_id, message),
    ]);
    return { alerts: [...orderAlerts, ...hints], macros, articles };
  }

  private async orderAlerts(storeId: string, customerId: string, intent: string | null, message: string, now: Date): Promise<CopilotAlert[]> {
    const orders: OrderView[] = await this.commerce.ordersForCustomer(customerId, 3).catch(() => []);
    const asksWhere = (intent !== null && WHERE_INTENTS.has(intent)) || WHERE_WORDS.test(message);
    const alerts: CopilotAlert[] = [];
    for (const o of orders) {
      const n = o.number ?? undefined;
      if (o.status === 'cancelled') {
        alerts.push({ kind: 'order_cancelled', severity: 'info', orderNumber: n, data: {} });
        continue;
      }
      if (o.financialStatus === 'refunded') alerts.push({ kind: 'order_refunded', severity: 'info', orderNumber: n, data: {} });
      else if (o.financialStatus === 'partially_refunded') alerts.push({ kind: 'order_partially_refunded', severity: 'info', orderNumber: n, data: {} });
      const shipped = o.tracking.some((t) => t.number) || o.fulfillmentStatus === 'fulfilled';
      const age = o.placedAt ? Math.floor((now.getTime() - new Date(o.placedAt).getTime()) / DAY) : 0;
      if (!shipped && age >= 3) alerts.push({ kind: 'not_shipped', severity: 'warning', orderNumber: n, data: { days: age } });
      for (const t of o.tracking.filter((x) => x.number).slice(0, 2)) {
        const s: ShipmentStatus | null = await this.shipments.status(storeId, t.number!, t.carrier).catch(() => null);
        if (!s) continue;
        const scanned = s.lastEvent?.time ? new Date(s.lastEvent.time) : null;
        const base = { orderNumber: n, trackingNumber: t.number! };
        if (s.state === 'delivered') {
          if (asksWhere) alerts.push({ kind: 'delivered_but_asking', severity: 'warning', ...base, data: { date: scanned ? scanned.toISOString() : null, location: s.lastEvent?.location ?? null } });
        } else if (s.state === 'exception' || s.state === 'failed_attempt' || s.state === 'expired') {
          alerts.push({ kind: 'shipment_problem', severity: 'warning', ...base, data: { state: s.state, detail: s.lastEvent?.description ?? null } });
        } else if (scanned && (s.state === 'in_transit' || s.state === 'info_received') && now.getTime() - scanned.getTime() > 5 * DAY) {
          alerts.push({ kind: 'shipment_stalled', severity: 'warning', ...base, data: { days: Math.floor((now.getTime() - scanned.getTime()) / DAY), location: s.lastEvent?.location ?? null } });
        }
      }
    }
    return alerts;
  }

  private async hints(conv: { id: string; customer_id: string; status: string; sla_due_at: Date | string | null; sla_breached_at: Date | string | null; first_response_at: Date | string | null }, now: Date): Promise<CopilotAlert[]> {
    const out: CopilotAlert[] = [];
    const recent = await this.db
      .selectFrom('conversations')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('customer_id', '=', conv.customer_id)
      .where('created_at', '>=', new Date(now.getTime() - 7 * DAY))
      .executeTakeFirstOrThrow();
    if (Number(recent.n) >= 3) out.push({ kind: 'repeat_contact', severity: 'warning', data: { count: Number(recent.n) } });
    const csat = await this.db
      .selectFrom('csat_surveys')
      .select(['rating', 'responded_at'])
      .where('customer_id', '=', conv.customer_id)
      .where('status', '=', 'answered')
      .where('conversation_id', '!=', conv.id)
      .orderBy('responded_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    if (csat && csat.rating !== null && csat.rating <= 2) out.push({ kind: 'low_csat', severity: 'info', data: { rating: csat.rating } });
    // sla_due_at is set while a reply is owed; once it has passed the SLA is breached, stamped or not
    // (sla_breached_at is the last breach and stays set after the reply).
    if (conv.status !== 'resolved' && conv.sla_due_at) {
      const ms = new Date(conv.sla_due_at).getTime() - now.getTime();
      if (ms <= 0) out.push({ kind: 'sla_breached', severity: 'warning', data: {} });
      else if (ms <= 30 * 60_000) out.push({ kind: 'sla_due', severity: 'warning', data: { minutes: Math.ceil(ms / 60_000) } });
    }
    return out;
  }

  private async macros(storeId: string, intent: string | null, message: string) {
    const words = terms(message);
    if (!words.size && !intent) return [];
    const rows = await this.db
      .selectFrom('macros')
      .select(['id', 'name', 'body', 'tags'])
      .where((eb) => eb.or([eb('store_id', '=', storeId), eb('store_id', 'is', null)]))
      .limit(500)
      .execute();
    return rows
      .map((m) => ({ m, score: macroScore(words, intent, { name: m.name, body: m.body, tags: parseJson<string[]>(m.tags, []) }) }))
      .filter((x) => x.score >= 3)
      .sort((a, b) => b.score - a.score || a.m.name.localeCompare(b.m.name))
      .slice(0, 3)
      .map(({ m }) => ({ id: m.id, name: m.name, preview: m.body.replace(/\s+/g, ' ').slice(0, 140) }));
  }

  private async articles(storeId: string, message: string) {
    if (message.trim().length < 4) return [];
    const { hits } = await this.knowledge.search(storeId, message, { limit: 8, keywordOnly: true }).catch(() => ({ hits: [] as Array<{ articleId: string; source: string }> }));
    const ids = [...new Set(hits.filter((h) => h.source !== 'product').map((h) => h.articleId))].slice(0, 3);
    if (!ids.length) return [];
    // The keyword fallback can return loosely related articles: keep those sharing a title word or two body words.
    const words = terms(message);
    const overlap = (text: string) => [...terms(text)].filter((t) => words.has(t)).length;
    const rows = (await this.db.selectFrom('kb_articles').select(['id', 'title', 'body', 'is_public', 'slug']).where('id', 'in', ids).execute()).filter(
      (r) => overlap(r.title) >= 1 || overlap(r.body) >= 2,
    );
    const helpUrl = (await this.help.settings(storeId).catch(() => null))?.url ?? null;
    return ids
      .map((id) => rows.find((r) => r.id === id))
      .filter((r): r is NonNullable<typeof r> => !!r)
      .map((r) => ({ id: r.id, title: r.title, excerpt: excerpt(r.body, 160), url: helpUrl && r.is_public === 1 && r.slug ? `${helpUrl}/a/${r.slug}` : null }));
  }
}
