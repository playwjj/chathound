import { sql, type Kysely } from 'kysely';

/** From the large-data benchmark: the "All" folder (no status) and customer history sort by recency; report date ranges. */
const statements = [
  'CREATE INDEX ix_conversations_recent ON conversations (store_id, last_message_at)',
  'CREATE INDEX ix_conversations_customer_recent ON conversations (customer_id, last_message_at)',
  'DROP INDEX ix_conversations_customer ON conversations',
  // Team report: replies per agent in a date range.
  'CREATE INDEX ix_messages_created ON messages (created_at, direction, kind)',
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
