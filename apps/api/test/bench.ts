/**
 * Large-data benchmark (not part of `npm test`):
 *   npx tsc -p tsconfig.json && BENCH_CONVERSATIONS=100000 node dist-test/test/bench.js
 * Seeds a separate database (chathound_benchtest; reseeded only when the size
 * changes or BENCH_RESEED=1), then times the endpoints the console calls most.
 */
import { performance } from 'node:perf_hooks';
import { sql } from 'kysely';
import { Client, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();
process.env.DB_NAME = process.env.BENCH_DB_NAME ?? 'chathound_benchtest';
const N = Number(process.env.BENCH_CONVERSATIONS ?? 50_000);
const MSGS = 6;
const WORDS = 'order parcel refund size colour delivery tracking blue green jacket shoes return exchange broken late address invoice discount coupon warranty'.split(' ');
const pick = <T>(a: T[], i: number) => a[i % a.length]!;

const { createDatabase } = await import('../src/db/database.js');
const { newId } = await import('../src/common/ids.js');
const { indexRows } = await import('../src/attributes/conditions.js');
const dbCfg = { host: process.env.DB_HOST!, port: Number(process.env.DB_PORT), user: process.env.DB_USER!, password: process.env.DB_PASSWORD!, database: process.env.DB_NAME! };

async function seeded(): Promise<number> {
  const db = createDatabase(dbCfg);
  try {
    const r = await sql<{ n: number }>`SELECT COUNT(*) AS n FROM conversations`.execute(db);
    return Number(r.rows[0]?.n ?? 0);
  } catch {
    return -1;
  } finally {
    await db.destroy();
  }
}

if (process.env.BENCH_RESEED === '1' || (await seeded()) !== N) {
  console.log(`Seeding ${N} conversations…`);
  await resetDatabase();
  const { app, base } = await startApp();
  const admin = new Client(base);
  await admin.login('admin', 'Kestrel7413');
  const stores = [];
  for (const name of ['Bench A', 'Bench B']) {
    const s = (await admin.post('/v1/stores', { name })).body;
    const ch = (await admin.post(`/v1/stores/${s.id}/channels`, { kind: 'email', name: 'Mail', settings: { address: `help@${s.id.toLowerCase()}.test` } })).body;
    stores.push({ id: s.id, channel: ch.id });
  }
  const me = (await admin.get('/v1/auth/me')).body;
  await app.close();
  const db = createDatabase(dbCfg);
  const t0 = performance.now();
  const start = Date.now() - 365 * 86400_000;
  const BATCH = 1000;
  for (let off = 0; off < N; off += BATCH) {
    const customers = [];
    const convs = [];
    const msgs = [];
    const tags = [];
    for (let i = off; i < Math.min(N, off + BATCH); i++) {
      const s = stores[i % 2]!;
      const cust = newId();
      const at = new Date(start + Math.floor((i / N) * 365 * 86400_000));
      customers.push({ id: cust, store_id: s.id, name: `Customer ${i}`, email: `c${i}@example.com`, phone: null, language: 'en', timezone: null, tags: null, note: null, custom_attributes: i % 4 === 0 ? JSON.stringify({ plan: pick(['gold', 'silver', 'bronze'], i), since: `2025-${String((i % 12) + 1).padStart(2, '0')}-01` }) : null, created_at: at, updated_at: at });
      const status = i > N - N / 10 ? pick(['open', 'open', 'pending', 'snoozed'], i) : 'resolved';
      const conv = newId();
      convs.push({
        id: conv, store_id: s.id, channel_id: s.channel, customer_id: cust, subject: `${pick(WORDS, i)} ${pick(WORDS, i * 7)} question ${i}`,
        status, priority: pick(['normal', 'normal', 'normal', 'high', 'low', 'urgent'], i), assignee_id: i % 3 === 0 ? me.id : null,
        snoozed_until: status === 'snoozed' ? new Date(Date.now() + 86400_000) : null, language: 'en', intent: pick(['order_status', 'order_tracking', 'return_policy', 'sizing', 'general'], i),
        intent_confidence: 0.9, ai_tier: pick(['A', 'B', 'C'], i), needs_human: i % 11 === 0 ? 1 : 0, message_count: MSGS,
        last_message_at: new Date(at.getTime() + MSGS * 600_000), last_customer_message_at: at, customer_last_seen_at: null,
        custom_attributes: i % 5 === 0 ? JSON.stringify({ refund_amount: (i % 400) + 1, warranty_no: `W-${i}` }) : null,
        first_response_at: new Date(at.getTime() + 600_000), resolved_at: status === 'resolved' ? new Date(at.getTime() + 7200_000) : null, created_at: at, updated_at: at,
      });
      for (let m = 0; m < MSGS; m++) {
        const out = m % 2 === 1;
        msgs.push({
          id: newId(), conversation_id: conv, kind: m === MSGS - 1 && i % 4 === 0 ? 'note' : 'message', direction: out ? 'out' : 'in', sender_type: out ? 'agent' : 'customer',
          sender_id: null, sender_name: null, body_text: `${pick(WORDS, i + m)} ${pick(WORDS, i * 3 + m)} ${pick(WORDS, i * 5 + m)} message ${m} of conversation ${i}. Thanks!`,
          body_html: null, status: null, error: null, ai_run_id: null, mentions: null, email_message_id: null, email_in_reply_to: null, email_references: null, original_text: null,
          created_at: new Date(at.getTime() + m * 600_000), updated_at: new Date(at.getTime() + m * 600_000),
        });
      }
      if (i % 5 === 0) tags.push({ conversation_id: conv, tag: pick(['vip', 'wholesale', 'return-request', 'damaged', 'urgent'], i) });
    }
    await db.insertInto('customers').values(customers).execute();
    await db.insertInto('conversations').values(convs as any).execute();
    await db.insertInto('messages').values(msgs).execute();
    if (tags.length) await db.insertInto('conversation_tags').values(tags).execute();
    const index = [
      ...customers.filter((c) => c.custom_attributes).flatMap((c) => indexRows('customer', c.id, JSON.parse(c.custom_attributes!))),
      ...convs.filter((c: any) => c.custom_attributes).flatMap((c: any) => indexRows('conversation', c.id, JSON.parse(c.custom_attributes))),
    ];
    if (index.length) await db.insertInto('attribute_index').values(index).execute();
    if (off % 20000 === 0) process.stdout.write(`  ${off}/${N}\r`);
  }
  await sql`ANALYZE TABLE conversations, messages, customers, conversation_tags`.execute(db);
  await db.destroy();
  console.log(`Seeded in ${Math.round((performance.now() - t0) / 1000)}s`);
}

const { app, base } = await startApp();
const admin = new Client(base);
await admin.login('admin', 'Kestrel7413');
const store = (await admin.get('/v1/stores')).body[0].id;
const sample = (await admin.get(`/v1/conversations?storeId=${store}&status=open&pageSize=1`)).body.data[0];
const cases: Array<[string, string]> = [
  ['inbox: open, page 1', `/v1/conversations?storeId=${store}&status=open`],
  ['inbox: all, page 1', `/v1/conversations?storeId=${store}`],
  ['inbox: all, page 200', `/v1/conversations?storeId=${store}&page=200`],
  ['inbox: mine', `/v1/conversations?storeId=${store}&assignee=me&status=open`],
  ['inbox: tag', `/v1/conversations?storeId=${store}&tag=vip`],
  ['inbox: priority+intent', `/v1/conversations?storeId=${store}&priority=urgent&intent=sizing`],
  ['folder counts', `/v1/conversations/counts?storeId=${store}`],
  ['top tags', `/v1/conversations/tags?storeId=${store}`],
  ['search: word', `/v1/conversations?storeId=${store}&q=jacket`],
  ['search: email', `/v1/conversations?storeId=${store}&q=c12345@example.com`],
  ['search: #number', `/v1/conversations?storeId=${store}&q=%23${sample?.number ?? 1}`],
  ['palette search', `/v1/search?q=warranty&storeId=${store}`],
  ['customers: q', `/v1/customers?storeId=${store}&q=Customer%201234`],
  ['conversation get', `/v1/conversations/${sample?.id}`],
  ['conversation messages', `/v1/conversations/${sample?.id}/messages`],
  ['customer history', `/v1/conversations?customerId=${sample?.customer?.id}&pageSize=50`],
  ['report: team 30d', `/v1/reports/team?storeId=${store}&from=${new Date(Date.now() - 30 * 86400_000).toISOString()}`],
  ['report: team 365d', `/v1/reports/team?storeId=${store}&from=${new Date(Date.now() - 365 * 86400_000).toISOString()}`],
  ['report: AI quality 30d', `/v1/reports/ai-quality?storeId=${store}&from=${new Date(Date.now() - 30 * 86400_000).toISOString()}`],
  ['notifications count', '/v1/notifications/unread-count'],
  ['views', '/v1/views'],
  ['attr: customer plan eq', `/v1/conversations?storeId=${store}&attr=customer.plan%3Aeq%3Agold`],
  ['attr: conv amount gt', `/v1/conversations?storeId=${store}&attr=conversation.refund_amount%3Agt%3A300`],
  ['attr: conv set + open', `/v1/conversations?storeId=${store}&status=open&attr=conversation.warranty_no%3Aset`],
  ['attr: customer date lt', `/v1/conversations?storeId=${store}&attr=customer.since%3Alt%3A2025-03-01`],
];
console.log(`\n${N} conversations, ${N * MSGS} messages. Median of 5 (ms):`);
for (const [name, path] of cases) {
  const times: number[] = [];
  let status = 0;
  for (let i = 0; i < 5; i++) {
    const t = performance.now();
    const r = await admin.get(path);
    times.push(performance.now() - t);
    status = r.status;
  }
  times.sort((a, b) => a - b);
  console.log(`${name.padEnd(26)} ${String(Math.round(times[2]!)).padStart(6)}${status === 200 ? '' : `  (HTTP ${status})`}`);
}
await app.close();
