import { sql, type Kysely } from 'kysely';

/** v2.0 custom attributes: definitions shared by all stores; values as JSON on customers and conversations. */
const statements = [
  `CREATE TABLE attribute_definitions (
    id CHAR(26) NOT NULL PRIMARY KEY,
    applies_to VARCHAR(16) NOT NULL,
    \`key\` VARCHAR(64) NOT NULL,
    label VARCHAR(120) NOT NULL,
    type VARCHAR(16) NOT NULL,
    options JSON NULL,
    description VARCHAR(500) NULL,
    position INT NOT NULL DEFAULT 0,
    created_at DATETIME(3) NOT NULL,
    updated_at DATETIME(3) NOT NULL,
    UNIQUE KEY ux_attribute_definitions_key (applies_to, \`key\`)
  )`,
  'ALTER TABLE customers ADD COLUMN custom_attributes JSON NULL',
  'ALTER TABLE conversations ADD COLUMN custom_attributes JSON NULL',
];

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
