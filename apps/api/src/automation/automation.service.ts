import { Inject, Injectable, Logger } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import type { AutomationRulesTable } from '../db/schema.js';
import { AuditService } from '../audit/audit.service.js';
import { SYSTEM_ACTOR, type Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { INTENT_NAMES } from '../ai/guardrails.js';
import { cleanConditions, conditionMatches, type AttrCondition } from '../attributes/conditions.js';
import { AttributesService } from '../attributes/attributes.service.js';

/**
 * Basic rules: when a customer message arrives (after AI triage, so intent is
 * known), if all conditions match, apply the actions. Rules run in position
 * order; "stop" ends processing.
 */
export interface RuleConditions {
  /** Any of these intents (needs AI). */
  intents?: string[];
  /** Any of these words/phrases in the message (case-insensitive). */
  keywords?: string[];
  channelKinds?: Array<'email' | 'widget'>;
  /** Only the first message of a conversation. */
  newConversation?: boolean;
  /** Latest order of the customer has this fulfillment status (e.g. unfulfilled, fulfilled). */
  orderFulfillment?: string[];
  /** Latest order total is at least this amount (in the order's own currency). */
  orderTotalMin?: number;
  /** Outside business hours. */
  outsideHours?: boolean;
  /** Custom attribute conditions on the conversation or the customer (all must match). */
  attributes?: AttrCondition[];
}

export interface RuleActions {
  addTags?: string[];
  assignTo?: string | null;
  /** Hand to this team; its auto-assignment then picks a member if nobody is assigned. */
  assignTeam?: string | null;
  priority?: 'low' | 'normal' | 'high' | 'urgent';
  status?: 'pending' | 'resolved' | 'snoozed';
  /** Send this fixed text (not AI). Supports {{customer.first_name}}, {{store.name}}. */
  reply?: string;
  /** Skip AI replies (drafts and auto) for matching messages. */
  disableAi?: boolean;
  /** Mark for human attention. */
  needsHuman?: boolean;
  /** Set conversation custom attributes (validated against their definitions; null clears). */
  setAttributes?: Record<string, unknown>;
  stop?: boolean;
}

export interface RuleFacts {
  intent: string | null;
  text: string;
  channelKind: string;
  newConversation: boolean;
  latestOrderFulfillment: string | null;
  latestOrderTotal: number | null;
  outsideHours: boolean;
  conversationAttributes?: Record<string, unknown>;
  customerAttributes?: Record<string, unknown>;
}

export function ruleMatches(c: RuleConditions, f: RuleFacts): boolean {
  if (c.intents?.length && (!f.intent || !c.intents.includes(f.intent))) return false;
  if (c.keywords?.length) {
    const t = f.text.toLowerCase();
    if (!c.keywords.some((k) => k.trim() && t.includes(k.trim().toLowerCase()))) return false;
  }
  if (c.channelKinds?.length && !c.channelKinds.includes(f.channelKind as 'email')) return false;
  if (c.newConversation !== undefined && c.newConversation !== f.newConversation) return false;
  if (c.orderFulfillment?.length && (!f.latestOrderFulfillment || !c.orderFulfillment.includes(f.latestOrderFulfillment))) return false;
  if (c.orderTotalMin !== undefined && c.orderTotalMin !== null && (f.latestOrderTotal === null || f.latestOrderTotal < c.orderTotalMin)) return false;
  if (c.outsideHours !== undefined && c.outsideHours !== f.outsideHours) return false;
  for (const a of c.attributes ?? []) {
    if (!conditionMatches(a, (a.target === 'customer' ? f.customerAttributes : f.conversationAttributes) ?? {})) return false;
  }
  return true;
}

function ruleView(r: AutomationRulesTable) {
  return {
    id: r.id,
    storeId: r.store_id,
    name: r.name,
    isActive: r.is_active === 1,
    position: r.position,
    conditions: parseJson<RuleConditions>(r.conditions, {}),
    actions: parseJson<RuleActions>(r.actions, {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}
export type RuleView = ReturnType<typeof ruleView>;

@Injectable()
export class AutomationService {
  private readonly logger = new Logger('Automation');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly attributes: AttributesService,
  ) {}

  private async validate(storeId: string, c: RuleConditions, a: RuleActions) {
    if (c.intents?.some((i) => !INTENT_NAMES.includes(i as never))) throw invalid('Unknown intent', { intents: INTENT_NAMES });
    if (a.assignTo) {
      const u = await this.db.selectFrom('users').select('id').where('id', '=', a.assignTo).executeTakeFirst();
      if (!u) throw invalid('Unknown agent in assignTo');
    }
    if (a.assignTeam) {
      const t = await this.db.selectFrom('teams').select('id').where('id', '=', a.assignTeam).executeTakeFirst();
      if (!t) throw invalid('Unknown team in assignTeam');
    }
    if (a.reply !== undefined && !a.reply.trim()) throw invalid('Reply text is empty');
    if (c.attributes !== undefined) c.attributes = cleanConditions(c.attributes);
    if (a.setAttributes !== undefined) {
      if (!a.setAttributes || typeof a.setAttributes !== 'object' || Array.isArray(a.setAttributes) || !Object.keys(a.setAttributes).length) throw invalid('setAttributes is an object of attribute values');
      await this.attributes.normalise('conversation', {}, a.setAttributes);
    }
    if (!Object.keys(a).length) throw invalid('A rule needs at least one action');
    const store = await this.db.selectFrom('stores').select('id').where('id', '=', storeId).executeTakeFirst();
    if (!store) throw notFound('Store');
  }

  async list(storeId?: string, storeIds?: string[]) {
    let q = this.db.selectFrom('automation_rules').selectAll().orderBy('position').orderBy('created_at');
    if (storeId) q = q.where('store_id', '=', storeId);
    if (storeIds) q = q.where('store_id', 'in', storeIds.length ? storeIds : ['-']);
    return (await q.execute()).map(ruleView);
  }

  async create(actor: Actor, dto: { storeId: string; name: string; isActive?: boolean; conditions: RuleConditions; actions: RuleActions; position?: number }) {
    await this.validate(dto.storeId, dto.conditions, dto.actions);
    const id = newId();
    const now = new Date();
    await this.db
      .insertInto('automation_rules')
      .values({ id, store_id: dto.storeId, name: dto.name, is_active: dto.isActive === false ? 0 : 1, position: dto.position ?? 0, conditions: JSON.stringify(dto.conditions), actions: JSON.stringify(dto.actions), created_at: now, updated_at: now })
      .execute();
    await this.audit.record(actor, { action: 'automation.created', entityType: 'automation_rule', entityId: id, changes: dto });
    return ruleView(await this.db.selectFrom('automation_rules').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
  }

  async update(actor: Actor, id: string, dto: { name?: string; isActive?: boolean; conditions?: RuleConditions; actions?: RuleActions; position?: number }) {
    const r = await this.db.selectFrom('automation_rules').selectAll().where('id', '=', id).executeTakeFirst();
    if (!r) throw notFound('Rule');
    await this.validate(r.store_id, dto.conditions ?? parseJson(r.conditions, {}), dto.actions ?? parseJson(r.actions, {}));
    await this.db
      .updateTable('automation_rules')
      .set({
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.isActive !== undefined && { is_active: dto.isActive ? 1 : 0 }),
        ...(dto.conditions && { conditions: JSON.stringify(dto.conditions) }),
        ...(dto.actions && { actions: JSON.stringify(dto.actions) }),
        ...(dto.position !== undefined && { position: dto.position }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    await this.audit.record(actor, { action: 'automation.updated', entityType: 'automation_rule', entityId: id, changes: dto });
    return ruleView(await this.db.selectFrom('automation_rules').selectAll().where('id', '=', id).executeTakeFirstOrThrow());
  }

  async remove(actor: Actor, id: string) {
    const res = await this.db.deleteFrom('automation_rules').where('id', '=', id).executeTakeFirst();
    if (!Number(res.numDeletedRows)) throw notFound('Rule');
    await this.audit.record(actor, { action: 'automation.deleted', entityType: 'automation_rule', entityId: id });
  }

  /** Active rules matching the facts, in order, up to the first with stop. */
  async matching(storeId: string, facts: RuleFacts): Promise<RuleView[]> {
    const rules = (await this.list(storeId)).filter((r) => r.isActive);
    const out: RuleView[] = [];
    for (const r of rules) {
      if (!ruleMatches(r.conditions, facts)) continue;
      out.push(r);
      if (r.actions.stop) break;
    }
    return out;
  }

  static readonly actor = { ...SYSTEM_ACTOR, name: 'Automation' };
}
