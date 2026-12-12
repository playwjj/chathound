import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('data retention', () => {
  let app: INestApplication;
  let base: string;
  let admin: Client;
  let email: any;
  let db: any;
  let seq = 0;
  const mail = async (subject: string) => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: `r${++seq}@example.com`, to: 'help@r.test', subject, text: subject, messageId: `<rt${seq}@x>` }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    return r.body.conversationId as string;
  };
  const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000);

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    admin = new Client(base);
    await admin.login('admin', 'Kestrel7413');
    const storeId = (await admin.post('/v1/stores', { name: 'Ret' })).body.id;
    email = (await admin.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@r.test' } })).body;
    const { DATABASE } = await import('../src/db/database.js');
    db = app.get(DATABASE);
  });
  after(() => app?.close());

  it('validates the policy and keeps everything by default', async () => {
    const s = (await admin.get('/v1/settings')).body;
    assert.deepEqual(s.retention, { conversationsDays: null, aiDetailsDays: null, auditDays: null });
    assert.equal((await admin.patch('/v1/settings', { retention: { conversationsDays: 5 } })).status, 422);
    assert.equal((await admin.patch('/v1/settings', { retention: { auditDays: 30 } })).status, 422);
    const { RetentionService } = await import('../src/maintenance/retention.service.js');
    assert.deepEqual(await app.get(RetentionService).run(), { conversations: 0, messages: 0, attachments: 0, aiRunDetails: 0, auditEntries: 0 });
  });

  it('deletes old resolved conversations, clears old AI details, prunes the audit log', async () => {
    const oldResolved = await mail('Old resolved');
    const oldOpen = await mail('Old but open');
    const recentResolved = await mail('Recent resolved');
    for (const id of [oldResolved, recentResolved]) await admin.patch(`/v1/conversations/${id}`, { status: 'resolved' });
    await db.updateTable('conversations').set({ last_message_at: daysAgo(400) }).where('id', 'in', [oldResolved, oldOpen]).execute();
    const conv = await db.selectFrom('conversations').select('store_id').where('id', '=', recentResolved).executeTakeFirstOrThrow();
    const run = { id: '01RETENTIONAIRUN0000000000' };
    await db
      .insertInto('ai_runs')
      .values({ id: run.id, store_id: conv.store_id, conversation_id: recentResolved, message_id: null, purpose: 'draft', model: 'm', intent: null, confidence: null, tier: null, input_summary: 'q', context: '{"x":1}', tool_calls: null, output: 'draft', citations: null, prompt_tokens: 10, completion_tokens: 5, cost: 0.01, latency_ms: 5, disposition: 'sent', error: null, created_at: daysAgo(60), updated_at: daysAgo(60) })
      .execute();
    await db.updateTable('audit_logs').set({ created_at: daysAgo(500) }).where('action', '=', 'store.created').execute();

    const r = await admin.patch('/v1/settings', { retention: { conversationsDays: 365, aiDetailsDays: 30, auditDays: 365 } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.retention, { conversationsDays: 365, aiDetailsDays: 30, auditDays: 365 });

    const { RetentionService } = await import('../src/maintenance/retention.service.js');
    const result = await app.get(RetentionService).run();
    assert.equal(result.conversations, 1);
    assert.ok(result.messages >= 1);
    assert.ok(result.auditEntries >= 1);
    assert.equal((await admin.get(`/v1/conversations/${oldResolved}`)).status, 404);
    assert.equal((await admin.get(`/v1/conversations/${oldOpen}`)).status, 200, 'open conversations stay');
    assert.equal((await admin.get(`/v1/conversations/${recentResolved}`)).status, 200, 'recent ones stay');
    const afterRun = await db.selectFrom('ai_runs').select(['context', 'output', 'input_summary', 'cost', 'prompt_tokens']).where('id', '=', run.id).executeTakeFirst();
    assert.deepEqual([afterRun.context, afterRun.output, afterRun.input_summary, Number(afterRun.cost), afterRun.prompt_tokens], [null, null, null, 0.01, 10]);
    assert.equal(result.aiRunDetails, 1);
    assert.equal((await db.selectFrom('audit_logs').select('id').where('action', '=', 'store.created').execute()).length, 0);
    assert.ok((await db.selectFrom('audit_logs').select('id').where('action', '=', 'retention.applied').execute()).length >= 1);

    // Keep forever again.
    const back = await admin.patch('/v1/settings', { retention: { conversationsDays: null } });
    assert.equal(back.body.retention.conversationsDays, null);
    assert.equal(back.body.retention.auditDays, 365);
  });
});
