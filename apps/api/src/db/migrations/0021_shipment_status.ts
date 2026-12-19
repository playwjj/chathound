import { sql, type Kysely } from 'kysely';

/** v2.1: shipment status from a tracking service with the store's own key, cached. */
const statements = [
  'ALTER TABLE stores ADD COLUMN shipment_tracking TEXT NULL',
  `CREATE TABLE shipment_status (
    store_id CHAR(26) NOT NULL,
    tracking_number VARCHAR(64) NOT NULL,
    provider VARCHAR(16) NOT NULL,
    data JSON NULL,
    error VARCHAR(255) NULL,
    fetched_at DATETIME(3) NOT NULL,
    PRIMARY KEY (store_id, tracking_number),
    KEY ix_shipment_status_fetched (fetched_at)
  )`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
