import { sql, type Kysely } from 'kysely';

/** CSAT surveys: one per resolved conversation, answered through a tokenised public link. */
const statements = [
  `CREATE TABLE csat_surveys (
    id CHAR(26) NOT NULL PRIMARY KEY,
    store_id CHAR(26) NOT NULL,
    conversation_id CHAR(26) NOT NULL,
    customer_id CHAR(26) NOT NULL,
    assignee_id CHAR(26) NULL,
    token_hash CHAR(64) NOT NULL,
    email VARCHAR(255) NOT NULL,
    status VARCHAR(16) NOT NULL,
    rating TINYINT NULL,
    comment TEXT NULL,
    created_at DATETIME(3) NOT NULL,
    sent_at DATETIME(3) NULL,
    responded_at DATETIME(3) NULL,
    UNIQUE KEY uq_csat_token (token_hash),
    KEY ix_csat_store (store_id, responded_at),
    KEY ix_csat_conversation (conversation_id),
    KEY ix_csat_assignee (assignee_id)
  )`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
