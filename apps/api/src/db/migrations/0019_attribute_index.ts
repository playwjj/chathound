import { sql, type Kysely } from 'kysely';

/**
 * Indexed copy of custom attribute values, so list filters and view counts do
 * not scan JSON (benchmark: 0.3-0.9 s at 100k conversations without it). The
 * JSON columns stay the source of truth; the service keeps this in step.
 */
const statements = [
  `CREATE TABLE attribute_index (
    target VARCHAR(16) NOT NULL,
    record_id CHAR(26) NOT NULL,
    \`key\` VARCHAR(64) NOT NULL,
    value_text VARCHAR(191) NULL,
    value_num DECIMAL(30,6) NULL,
    PRIMARY KEY (target, record_id, \`key\`),
    KEY ix_attribute_index_text (target, \`key\`, value_text, record_id),
    KEY ix_attribute_index_num (target, \`key\`, value_num, record_id)
  )`,
];

export function indexRows(target: string, recordId: string, values: Record<string, unknown>) {
  return Object.entries(values)
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([key, v]) => {
      const text = String(v).toLowerCase().slice(0, 191);
      const num = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) && Math.abs(Number(v)) < 1e24 ? Number(v) : null;
      return { target, record_id: recordId, key, value_text: text, value_num: num };
    });
}

export async function up(db: Kysely<any>): Promise<void> {
  for (const s of statements) await sql.raw(s).execute(db);
  for (const [table, target] of [['customers', 'customer'], ['conversations', 'conversation']] as const) {
    let after = '';
    for (;;) {
      const rows: Array<{ id: string; custom_attributes: unknown }> = await db
        .selectFrom(table)
        .select(['id', 'custom_attributes'])
        .where('custom_attributes', 'is not', null)
        .where('id', '>', after)
        .orderBy('id')
        .limit(1000)
        .execute();
      if (!rows.length) break;
      const values = rows.flatMap((r) => {
        try {
          const parsed = typeof r.custom_attributes === 'string' ? JSON.parse(r.custom_attributes) : r.custom_attributes;
          return parsed && typeof parsed === 'object' ? indexRows(target, r.id, parsed as Record<string, unknown>) : [];
        } catch {
          return [];
        }
      });
      if (values.length) await db.insertInto('attribute_index').values(values).execute();
      after = rows[rows.length - 1]!.id;
    }
  }
}

export async function down(): Promise<void> {
  throw new Error('Irreversible');
}
