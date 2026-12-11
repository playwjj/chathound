import { sql, type Kysely } from 'kysely';

/** History imports (MBOX, CSV, JSON) and their results. */
const statements = [
  `CREATE TABLE import_runs (
    id CHAR(26) NOT NULL PRIMARY KEY,
    store_id CHAR(26) NOT NULL,
    channel_id CHAR(26) NOT NULL,
    format VARCHAR(16) NOT NULL,
    filename VARCHAR(255) NOT NULL,
    file_key VARCHAR(255) NULL,
    options LONGTEXT NOT NULL,
    status VARCHAR(16) NOT NULL,
    stats LONGTEXT NULL,
    error TEXT NULL,
    created_by CHAR(26) NULL,
    created_at DATETIME(3) NOT NULL,
    finished_at DATETIME(3) NULL,
    KEY ix_import_runs_store (store_id, created_at)
  )`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
