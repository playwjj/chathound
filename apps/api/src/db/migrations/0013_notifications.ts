import { sql, type Kysely } from 'kysely';

/** In-app notification center (the bell): mentions, assignments, customer replies, SLA breaches. */
const statements = [
  `CREATE TABLE notifications (
    id CHAR(26) NOT NULL PRIMARY KEY,
    user_id CHAR(26) NOT NULL,
    kind VARCHAR(16) NOT NULL,
    conversation_id CHAR(26) NOT NULL,
    message_id CHAR(26) NULL,
    actor_name VARCHAR(120) NOT NULL DEFAULT '',
    text VARCHAR(300) NOT NULL DEFAULT '',
    read_at DATETIME(3) NULL,
    created_at DATETIME(3) NOT NULL,
    KEY ix_notifications_user (user_id, read_at, created_at),
    KEY ix_notifications_conv (conversation_id),
    CONSTRAINT fk_notifications_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_notifications_conv FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
  )`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
