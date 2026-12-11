import { Inject, Injectable } from '@nestjs/common';
import type { Kysely, Transaction } from 'kysely';
import type { Actor } from '../auth/actor.js';
import { DATABASE, type Database } from '../db/database.js';
import type { DB } from '../db/schema.js';
import { parseJson } from '../common/json.js';
import type { Page } from '../common/pagination.js';

export type Executor = Kysely<DB> | Transaction<DB>;

export interface AuditEntry {
  action: string;
  entityType?: string;
  entityId?: string;
  changes?: unknown;
}

/** Append-only audit log. There is intentionally no update or delete. */
@Injectable()
export class AuditService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async record(actor: Actor, entry: AuditEntry, executor: Executor = this.db): Promise<void> {
    await executor
      .insertInto('audit_logs')
      .values({
        actor_type: actor.kind,
        actor_id: actor.kind === 'system' ? null : actor.id,
        actor_name: actor.name,
        action: entry.action,
        entity_type: entry.entityType ?? null,
        entity_id: entry.entityId ?? null,
        changes: entry.changes === undefined ? null : JSON.stringify(entry.changes),
        ip: actor.ip,
        created_at: new Date(),
      })
      .execute();
  }

  async list(q: { page: number; pageSize: number; entityType?: string; entityId?: string; action?: string }): Promise<Page<unknown>> {
    let query = this.db.selectFrom('audit_logs');
    if (q.entityType) query = query.where('entity_type', '=', q.entityType);
    if (q.entityId) query = query.where('entity_id', '=', q.entityId);
    if (q.action) query = query.where('action', 'like', `${q.action}%`);
    const [rows, count] = await Promise.all([
      query.selectAll().orderBy('id', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
    ]);
    return {
      data: rows.map((r) => ({
        id: Number(r.id),
        actor: { type: r.actor_type, id: r.actor_id, name: r.actor_name },
        action: r.action,
        entityType: r.entity_type,
        entityId: r.entity_id,
        changes: parseJson(r.changes, null),
        ip: r.ip,
        createdAt: r.created_at,
      })),
      page: q.page,
      pageSize: q.pageSize,
      total: Number(count.n),
    };
  }
}
