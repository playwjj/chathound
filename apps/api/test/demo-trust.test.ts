import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, resetDatabase, startApp, testEnv } from './helpers.js';
import { installFakes } from './fakes.js';

testEnv();
delete process.env.DEMO_MODE;

describe('AI trust centre and read-only demo mode', () => {
  let app: INestApplication;
  let base: string;
  let storeId: string;

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = installFakes();
    ({ app, base } = await startApp());
    const c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Trust Store' })).body.id;
    await c.patch(`/v1/stores/${storeId}/ai-settings`, {
      enabled: true,
      autoReply: true,
      disabledIntents: ['store_info'],
      main: { baseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'm' },
    });
    const { DATABASE } = await import('../src/db/database.js');
    const db: any = app.get(DATABASE);
    const now = new Date();
    const run = (id: string, disposition: string, extra: Record<string, unknown> = {}) => ({
      id,
      store_id: storeId,
      conversation_id: null,
      message_id: null,
      purpose: 'reply',
      model: 'm',
      intent: 'order_status',
      confidence: 0.9,
      tier: 'A',
      input_summary: null,
      context: null,
      tool_calls: null,
      output: 'Your order shipped yesterday.',
      citations: JSON.stringify(['order:1']),
      prompt_tokens: 10,
      completion_tokens: 5,
      cost: 0.001,
      latency_ms: 100,
      disposition,
      error: null,
      created_at: now,
      updated_at: now,
      ...extra,
    });
    await db
      .insertInto('ai_runs')
      .values([
        run('run-auto-1', 'auto_sent'),
        run('run-draft-1', 'sent_as_is', { intent: 'product_question', tier: 'B' }),
        run('run-hand-1', 'handoff', { error: 'the AI could not verify the answer' }),
      ])
      .execute();
  });
  after(async () => {
    delete process.env.DEMO_MODE;
    await app?.close();
  });

  it('trust centre: tiers, switches, 30-day counts, traceable auto-sent replies', async () => {
    const c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    const r = await c.get(`/v1/stores/${storeId}/ai-trust`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.tiers.map((x: any) => x.tier), ['A', 'B', 'C']);
    const a = r.body.tiers[0].intents;
    assert.equal(a.find((i: any) => i.name === 'order_status').disabled, false);
    assert.equal(a.find((i: any) => i.name === 'store_info').disabled, true);
    assert.ok(r.body.tiers[2].intents.some((i: any) => i.name === 'refund_request'));
    assert.equal(r.body.settings.autoReply, true);
    assert.deepEqual(
      [r.body.stats.counts.autoSent, r.body.stats.counts.drafts, r.body.stats.counts.sentAsIs, r.body.stats.counts.handoffs],
      [1, 1, 1, 1],
    );
    assert.equal(r.body.stats.recentAutoSent[0].id, 'run-auto-1');
    assert.deepEqual(r.body.stats.recentAutoSent[0].citations, ['order:1']);
    assert.equal((await new Client(base).get('/v1/demo-info')).body.demoMode, false);
  });

  it('demo mode: demo account signs in, reads pass, writes are refused', async () => {
    await app.close();
    process.env.DEMO_MODE = '1';
    ({ app, base } = await startApp());
    const anon = new Client(base);
    const info = await anon.get('/v1/demo-info');
    assert.deepEqual([info.body.demoMode, info.body.username], [true, 'demo']);
    const c = new Client(base);
    const login = await c.login(info.body.username, info.body.password);
    assert.equal(login.status, 200, JSON.stringify(login.body));
    assert.equal((await c.get('/v1/stores')).status, 200);
    assert.equal((await c.get(`/v1/stores/${storeId}/ai-trust`)).status, 200);
    const write = await c.post('/v1/stores', { name: 'Nope' });
    assert.equal(write.status, 403);
    assert.equal(write.body.error.code, 'demo_read_only');
    assert.equal((await c.patch(`/v1/stores/${storeId}/ai-settings`, { autoReply: false })).status, 403);
    assert.equal((await c.del(`/v1/stores/${storeId}`)).status, 403);
    // Sign-out still works.
    assert.equal((await c.post('/v1/auth/logout')).status, 204);
  });
});
