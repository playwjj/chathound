import { sql, type Kysely } from 'kysely';

/** A reply sent in the customer's language keeps what the agent wrote. */
const statements = [`ALTER TABLE messages ADD COLUMN original_text MEDIUMTEXT NULL`];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
