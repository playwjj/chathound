import { sql, type Kysely } from 'kysely';

/** Live events shared between instances (ROLE=web/worker); rows live a few minutes. */
const statements = [
  `CREATE TABLE event_relay (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    origin VARCHAR(64) NOT NULL,
    payload JSON NOT NULL,
    created_at DATETIME(3) NOT NULL,
    KEY ix_event_relay_created (created_at)
  )`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
