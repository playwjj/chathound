import { sql, type Kysely } from 'kysely';

/** v2.1: customer attributes visitors may fill in (widget pre-chat form and the page's identify call). */
const statements = ['ALTER TABLE attribute_definitions ADD COLUMN visitor_editable TINYINT(1) NOT NULL DEFAULT 0'];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
