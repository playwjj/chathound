import { sql, type Kysely } from 'kysely';

/** v2.2: agents following a conversation besides its assignee. */
const statements = [
  `CREATE TABLE conversation_participants (
    conversation_id CHAR(26) NOT NULL,
    user_id CHAR(26) NOT NULL,
    added_by CHAR(26) NULL,
    created_at DATETIME(3) NOT NULL,
    PRIMARY KEY (conversation_id, user_id),
    KEY ix_conversation_participants_user (user_id)
  )`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
