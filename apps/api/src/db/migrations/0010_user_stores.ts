import { sql, type Kysely } from 'kysely';

/** Store access per user. No rows = all stores (unchanged behaviour for existing users). */
const statements = [
  `CREATE TABLE user_stores (
    user_id CHAR(26) NOT NULL,
    store_id CHAR(26) NOT NULL,
    PRIMARY KEY (user_id, store_id),
    KEY ix_user_stores_store (store_id),
    CONSTRAINT fk_user_stores_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_user_stores_store FOREIGN KEY (store_id) REFERENCES stores(id) ON DELETE CASCADE
  )`,
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
