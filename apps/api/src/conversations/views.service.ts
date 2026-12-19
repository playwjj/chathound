import { Inject, Injectable } from '@nestjs/common';
import { AccessService } from '../auth/access.service.js';
import { can, type Actor } from '../auth/actor.js';
import { ApiError, invalid, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { DATABASE, type Database } from '../db/database.js';
import type { Selectable } from 'kysely';
import type { SavedViewsTable } from '../db/schema.js';
import { ConversationsService, PRIORITIES, STATUSES } from './conversations.service.js';
import { cleanConditions, type AttrCondition } from '../attributes/conditions.js';

/** What a view may filter on: the same fields as the conversation list. */
export interface ViewFilters {
  status?: string;
  storeId?: string;
  channelId?: string;
  assignee?: string;
  teamId?: string;
  tag?: string;
  priority?: string;
  intent?: string;
  aiTier?: string;
  needsHuman?: boolean;
  slaOverdue?: boolean;
  q?: string;
  /** Custom attribute conditions (all must match). */
  attributes?: AttrCondition[];
}

const STRING_KEYS = ['status', 'storeId', 'channelId', 'assignee', 'teamId', 'tag', 'priority', 'intent', 'aiTier', 'q'] as const;
const BOOL_KEYS = ['needsHuman', 'slaOverdue'] as const;

export function cleanFilters(raw: Record<string, unknown>): ViewFilters {
  const out: ViewFilters = {};
  for (const k of Object.keys(raw)) {
    if (k === 'attributes') continue;
    if (!(STRING_KEYS as readonly string[]).includes(k) && !(BOOL_KEYS as readonly string[]).includes(k)) throw invalid(`Unknown filter: ${k}`);
  }
  for (const k of STRING_KEYS) {
    const v = raw[k];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string' || v.length > 200) throw invalid(`Filter ${k} must be text`);
    out[k] = v;
  }
  for (const k of BOOL_KEYS) {
    const v = raw[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'boolean') throw invalid(`Filter ${k} must be true or false`);
    out[k] = v;
  }
  if (out.status && out.status !== 'all' && !(STATUSES as readonly string[]).includes(out.status)) throw invalid('Unknown status');
  if (out.priority && !(PRIORITIES as readonly string[]).includes(out.priority)) throw invalid('Unknown priority');
  if (out.aiTier && !['A', 'B', 'C'].includes(out.aiTier)) throw invalid('Unknown AI tier');
  const attributes = cleanConditions(raw.attributes);
  if (attributes.length) out.attributes = attributes;
  return out;
}

@Injectable()
export class ViewsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly conversations: ConversationsService,
    private readonly access: AccessService,
  ) {}

  private view(v: Selectable<SavedViewsTable>, actor: Actor) {
    return {
      id: v.id,
      name: v.name,
      shared: v.shared === 1,
      mine: v.owner_id === actor.userId,
      filters: parseJson<ViewFilters>(v.filters, {}),
      position: v.position,
    };
  }

  /** My views and shared ones, each with how many conversations it holds now. */
  async list(actor: Actor) {
    const rows = await this.db
      .selectFrom('saved_views')
      .selectAll()
      .where((eb) => eb.or([eb('owner_id', '=', actor.userId ?? '-'), eb('shared', '=', 1)]))
      .orderBy('position')
      .orderBy('name')
      .execute();
    return Promise.all(
      rows.map(async (r) => {
        const v = this.view(r, actor);
        return { ...v, count: await this.count(actor, v.filters) };
      }),
    );
  }

  private async count(actor: Actor, f: ViewFilters): Promise<number | null> {
    try {
      const scope = this.access.scope(actor, f.storeId);
      const page = await this.conversations.list(actor, {
        ...f,
        status: f.status === 'all' ? undefined : f.status,
        ...scope,
        page: 1,
        pageSize: 1,
      });
      return page.total;
    } catch {
      return null; // e.g. a shared view of a store this agent cannot see
    }
  }

  private async own(actor: Actor, id: string) {
    const v = await this.db.selectFrom('saved_views').selectAll().where('id', '=', id).executeTakeFirst();
    if (!v || (v.owner_id !== actor.userId && v.shared !== 1)) throw notFound('View');
    // Shared views belong to the team: changing them needs users.manage; personal ones only their owner.
    if (v.owner_id !== actor.userId && !can(actor, 'users.manage')) throw new ApiError(403, 'forbidden', 'Only administrators change shared views');
    return v;
  }

  async create(actor: Actor, dto: { name: string; filters: Record<string, unknown>; shared?: boolean }) {
    if (actor.kind !== 'user' || !actor.userId) throw new ApiError(403, 'forbidden', 'Views belong to agents, not API tokens');
    if (dto.shared && !can(actor, 'users.manage')) throw new ApiError(403, 'forbidden', 'Only administrators share views');
    const name = dto.name.trim();
    if (!name) throw invalid('Name the view');
    const filters = cleanFilters(dto.filters ?? {});
    const id = newId();
    const now = new Date();
    const position = Number((await this.db.selectFrom('saved_views').select((eb) => eb.fn.max('position').as('p')).where('owner_id', '=', actor.userId).executeTakeFirst())?.p ?? -1) + 1;
    await this.db
      .insertInto('saved_views')
      .values({ id, owner_id: actor.userId, shared: dto.shared ? 1 : 0, name, filters: JSON.stringify(filters), position, created_at: now, updated_at: now })
      .execute();
    return (await this.list(actor)).find((v) => v.id === id)!;
  }

  async update(actor: Actor, id: string, dto: { name?: string; filters?: Record<string, unknown>; shared?: boolean; position?: number }) {
    await this.own(actor, id);
    if (dto.shared !== undefined && !can(actor, 'users.manage')) throw new ApiError(403, 'forbidden', 'Only administrators share views');
    await this.db
      .updateTable('saved_views')
      .set({
        updated_at: new Date(),
        ...(dto.name !== undefined && { name: dto.name.trim() || (() => { throw invalid('Name the view'); })() }),
        ...(dto.filters !== undefined && { filters: JSON.stringify(cleanFilters(dto.filters)) }),
        ...(dto.shared !== undefined && { shared: dto.shared ? 1 : 0 }),
        ...(dto.position !== undefined && { position: dto.position }),
      })
      .where('id', '=', id)
      .execute();
    return (await this.list(actor)).find((v) => v.id === id)!;
  }

  async remove(actor: Actor, id: string) {
    await this.own(actor, id);
    await this.db.deleteFrom('saved_views').where('id', '=', id).execute();
  }
}
