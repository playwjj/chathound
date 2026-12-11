import { sql, type Kysely } from 'kysely';

/** Saved inbox filters (Chatwoot "custom views"): personal, or shared with everyone. */
const statements = [
  `CREATE TABLE saved_views (
    id CHAR(26) NOT NULL PRIMARY KEY,
    owner_id CHAR(26) NOT NULL,
    shared TINYINT(1) NOT NULL DEFAULT 0,
    name VARCHAR(80) NOT NULL,
    filters JSON NOT NULL,
    position INT NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    KEY ix_saved_views_owner (owner_id),
    KEY ix_saved_views_shared (shared),
    CONSTRAINT fk_saved_views_owner FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
  )`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
