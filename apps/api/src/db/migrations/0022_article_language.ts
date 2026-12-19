import { sql, type Kysely } from 'kysely';

/** v2.1: an article's language (null: any), for the help center language switch and widget suggestions. */
const statements = ['ALTER TABLE kb_articles ADD COLUMN language VARCHAR(16) NULL'];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
