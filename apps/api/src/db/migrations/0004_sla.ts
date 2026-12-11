import { sql, type Kysely } from 'kysely';

/** SLA: when the current wait for a reply is due, and whether it was missed. */
const statements = [
  `ALTER TABLE conversations
    ADD COLUMN sla_due_at DATETIME(3) NULL,
    ADD COLUMN sla_breached_at DATETIME(3) NULL,
    ADD KEY ix_conversations_sla (sla_due_at)`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
