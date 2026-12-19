import { sql, type Kysely } from 'kysely';

/** v2.1: searches that found nothing (term and daily count only; no visitor data). */
const statements = [
  `CREATE TABLE help_search_misses (
    store_id CHAR(26) NOT NULL,
    day DATE NOT NULL,
    term VARCHAR(100) NOT NULL,
    searches INT NOT NULL DEFAULT 0,
    PRIMARY KEY (store_id, day, term),
    KEY ix_help_search_misses_day (store_id, day)
  )`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
