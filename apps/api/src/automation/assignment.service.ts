import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { DATABASE, type Database } from '../db/database.js';
import { parseJson } from '../common/json.js';
import { WILDCARD } from '../auth/permissions.js';

/**
 * Picks an agent for a new conversation: online, active, allowed to reply;
 * fewest open/pending conversations first, then the one assigned longest ago.
 */
@Injectable()
export class AssignmentService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  /** teamId: only that team's members are candidates. */
  async pick(storeId?: string, teamId?: string | null): Promise<string | null> {
    let q = this.db.selectFrom('users').select(['id', 'last_assigned_at']).where('is_active', '=', 1).where('availability', '=', 'online');
    if (teamId) q = q.where('id', 'in', this.db.selectFrom('team_members').select('user_id').where('team_id', '=', teamId));
    let users = await q.execute();
    if (!users.length) return null;
    if (storeId) {
      // Agents limited to other stores are not candidates.
      const limits = await this.db.selectFrom('user_stores').select(['user_id', 'store_id']).where('user_id', 'in', users.map((u) => u.id)).execute();
      users = users.filter((u) => {
        const mine = limits.filter((l) => l.user_id === u.id);
        return !mine.length || mine.some((l) => l.store_id === storeId);
      });
      if (!users.length) return null;
    }
    const roles = await this.db
      .selectFrom('user_roles')
      .innerJoin('roles', 'roles.id', 'user_roles.role_id')
      .select(['user_roles.user_id', 'roles.permissions'])
      .where('user_roles.user_id', 'in', users.map((u) => u.id))
      .execute();
    const canReply = new Set(
      roles.filter((r) => parseJson<string[]>(r.permissions, []).some((p) => p === WILDCARD || p === 'inbox.reply')).map((r) => r.user_id),
    );
    const eligible = users.filter((u) => canReply.has(u.id));
    if (!eligible.length) return null;
    const load = await this.db
      .selectFrom('conversations')
      .select(['assignee_id', (eb) => eb.fn.countAll<number>().as('n')])
      .where('assignee_id', 'in', eligible.map((u) => u.id))
      .where('status', 'in', ['open', 'pending'])
      .groupBy('assignee_id')
      .execute();
    const count = new Map(load.map((l) => [l.assignee_id!, Number(l.n)]));
    eligible.sort((a, b) => (count.get(a.id) ?? 0) - (count.get(b.id) ?? 0) || (a.last_assigned_at?.getTime() ?? 0) - (b.last_assigned_at?.getTime() ?? 0));
    const chosen = eligible[0]!.id;
    await this.db.updateTable('users').set({ last_assigned_at: sql`NOW(3)` }).where('id', '=', chosen).execute();
    return chosen;
  }
}
