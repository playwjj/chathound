import { sql, type Kysely } from 'kysely';

/**
 * v2.0 public help center: articles can be published (slug, category), each
 * store gets a help center address, and views/votes/deflections are counted
 * per day (aggregated rows, so there is nothing to purge).
 */
const statements = [
  'ALTER TABLE kb_articles ADD COLUMN is_public TINYINT(1) NOT NULL DEFAULT 0, ADD COLUMN slug VARCHAR(120) NULL, ADD COLUMN category VARCHAR(120) NULL',
  'CREATE UNIQUE INDEX ux_kb_articles_slug ON kb_articles (store_id, slug)',
  'CREATE INDEX ix_kb_articles_public ON kb_articles (store_id, is_public, is_active)',
  'ALTER TABLE stores ADD COLUMN help_slug VARCHAR(64) NULL, ADD COLUMN help_center JSON NULL',
  'CREATE UNIQUE INDEX ux_stores_help_slug ON stores (help_slug)',
  `CREATE TABLE help_stats (
    store_id CHAR(26) NOT NULL,
    article_id CHAR(26) NOT NULL DEFAULT '',
    day DATE NOT NULL,
    source VARCHAR(16) NOT NULL,
    views INT NOT NULL DEFAULT 0,
    helpful INT NOT NULL DEFAULT 0,
    unhelpful INT NOT NULL DEFAULT 0,
    searches INT NOT NULL DEFAULT 0,
    deflections INT NOT NULL DEFAULT 0,
    PRIMARY KEY (store_id, day, article_id, source),
    KEY ix_help_stats_article (article_id)
  )`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
