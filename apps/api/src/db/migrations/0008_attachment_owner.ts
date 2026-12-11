import { sql, type Kysely } from 'kysely';

/** Who uploaded an attachment that is not sent yet (a widget visitor may only send their own uploads). */
const statements = [`ALTER TABLE attachments ADD COLUMN uploaded_by VARCHAR(64) NULL`];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
