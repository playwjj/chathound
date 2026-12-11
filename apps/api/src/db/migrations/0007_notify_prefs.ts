import { sql, type Kysely } from 'kysely';

/** Per-agent email notification preferences. */
const statements = [
  `ALTER TABLE users
    ADD COLUMN notify_email_mention TINYINT(1) NOT NULL DEFAULT 1,
    ADD COLUMN notify_email_assign TINYINT(1) NOT NULL DEFAULT 1`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
