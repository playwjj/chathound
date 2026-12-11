import { Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { DATABASE, type Database } from '../db/database.js';

export interface TeamInput {
  name: string;
  description?: string;
  autoAssign?: boolean;
  memberIds?: string[];
}

/** Agent teams: groups of agents a conversation can be handed to (Chatwoot-style). */
@Injectable()
export class TeamsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async list() {
    const [teams, members, open] = await Promise.all([
      this.db.selectFrom('teams').selectAll().orderBy('name').execute(),
      this.db
        .selectFrom('team_members')
        .innerJoin('users', 'users.id', 'team_members.user_id')
        .select(['team_members.team_id', 'users.id', 'users.display_name', 'users.availability', 'users.is_active'])
        .orderBy('users.display_name')
        .execute(),
      this.db
        .selectFrom('conversations')
        .select(['team_id', (eb) => eb.fn.countAll<number>().as('n')])
        .where('team_id', 'is not', null)
        .where('status', '=', 'open')
        .groupBy('team_id')
        .execute(),
    ]);
    return teams.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      autoAssign: t.auto_assign === 1,
      openConversations: Number(open.find((o) => o.team_id === t.id)?.n ?? 0),
      members: members
        .filter((m) => m.team_id === t.id)
        .map((m) => ({ id: m.id, name: m.display_name, availability: m.availability, isActive: m.is_active === 1 })),
    }));
  }

  async get(id: string) {
    const t = (await this.list()).find((x) => x.id === id);
    if (!t) throw notFound('Team');
    return t;
  }

  /** Team ids a user belongs to. */
  async teamsOf(userId: string | null): Promise<string[]> {
    if (!userId) return [];
    return (await this.db.selectFrom('team_members').select('team_id').where('user_id', '=', userId).execute()).map((r) => r.team_id);
  }

  private async checkMembers(ids: string[] | undefined) {
    if (!ids?.length) return;
    const found = await this.db.selectFrom('users').select('id').where('id', 'in', ids).execute();
    if (found.length !== new Set(ids).size) throw invalid('Unknown agent');
  }

  async create(actor: Actor, dto: TeamInput) {
    const name = dto.name.trim();
    if (!name) throw invalid('Team name is required');
    await this.checkMembers(dto.memberIds);
    const id = newId();
    const now = new Date();
    await this.db.transaction().execute(async (trx) => {
      await trx
        .insertInto('teams')
        .values({ id, name, description: (dto.description ?? '').trim(), auto_assign: dto.autoAssign === false ? 0 : 1, created_at: now, updated_at: now })
        .execute();
      for (const u of new Set(dto.memberIds ?? [])) await trx.insertInto('team_members').values({ team_id: id, user_id: u }).execute();
      await this.audit.record(actor, { action: 'team.created', entityType: 'team', entityId: id, changes: dto }, trx);
    });
    return this.get(id);
  }

  async update(actor: Actor, id: string, dto: Partial<TeamInput>) {
    await this.get(id);
    await this.checkMembers(dto.memberIds);
    await this.db.transaction().execute(async (trx) => {
      await trx
        .updateTable('teams')
        .set({
          updated_at: new Date(),
          ...(dto.name !== undefined && { name: dto.name.trim() || invalidName() }),
          ...(dto.description !== undefined && { description: dto.description.trim() }),
          ...(dto.autoAssign !== undefined && { auto_assign: dto.autoAssign ? 1 : 0 }),
        })
        .where('id', '=', id)
        .execute();
      if (dto.memberIds) {
        await trx.deleteFrom('team_members').where('team_id', '=', id).execute();
        for (const u of new Set(dto.memberIds)) await trx.insertInto('team_members').values({ team_id: id, user_id: u }).execute();
      }
      await this.audit.record(actor, { action: 'team.updated', entityType: 'team', entityId: id, changes: dto }, trx);
    });
    return this.get(id);
  }

  /** Conversations of a deleted team stay, without a team. */
  async remove(actor: Actor, id: string) {
    await this.get(id);
    await this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('teams').where('id', '=', id).execute();
      await this.audit.record(actor, { action: 'team.deleted', entityType: 'team', entityId: id }, trx);
    });
  }
}

function invalidName(): never {
  throw invalid('Team name is required');
}
