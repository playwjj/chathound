import { sql, type Kysely } from 'kysely';

/** Agent availability (online / away) and fair auto-assignment. */
const statements = [
  `ALTER TABLE users
    ADD COLUMN availability VARCHAR(16) NOT NULL DEFAULT 'online',
    ADD COLUMN last_assigned_at DATETIME(3) NULL`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
