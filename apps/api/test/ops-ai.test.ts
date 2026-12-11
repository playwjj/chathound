import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';
import { fakeModel, installFakes } from './fakes.js';

testEnv();

describe('health alerts, AI budget, reply translation, AI quality report', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let good: any;
  let OUTBOX: any[];
  let db: any;
  let seq = 0;

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = installFakes();
    ({ app, base } = await startApp());
    ({ FAKE_OUTBOX: OUTBOX } = await import('../src/email/email.service.js'));
    const { DATABASE } = await import('../src/db/database.js');
    db = app.get(DATABASE);
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    await c.patch('/v1/auth/me', { email: 'owner@shop.test' });
    storeId = (await c.post('/v1/stores', { name: 'Ops Store' })).body.id;
    good = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Good mail', settings: { address: 'help@ops.test' } })).body;
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { enabled: true, main: { baseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'm', inputPrice: 1000, outputPrice: 1000 } });
  });
  after(async () => {
    await app?.close();
  });

  const mail = async (channel: any, from: string, text: string) => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${channel.publicKey}`, rawEmail({ from, to: 'x@ops.test', subject: `T${++seq}`, text, messageId: `<o${seq}@x>` }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${channel.inboundSecret}`,
    });
    await drain(app);
    return r.body.conversationId as string;
  };

  it('reports failing email, store connections and AI; emails admins once a day', async () => {
    const broken = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Broken mail', settings: { address: '' } })).body;
    const id = await mail(broken, 'pat@example.com', 'hello');
    await c.post(`/v1/conversations/${id}/reply`, { text: 'hi' });
    await drain(app);
    const now = new Date();
    await db.insertInto('commerce_connections').values({ id: 'CONNOPS0000000000000000001', store_id: storeId, platform: 'shopify', name: 'Main shop', base_url: 'x.myshopify.com', credentials: 'v1:a:b:c', webhook_key: 'ko', status: 'active', last_sync_at: null, last_error: 'Shopify refused the access token', created_at: now, updated_at: now }).execute();
    fakeModel.fail = true;
    for (let i = 0; i < 3; i++) await mail(good, `f${i}@example.com`, 'Where is my order?');
    fakeModel.fail = false;

    const issues = (await c.get('/v1/system/health')).body;
    const areas = issues.map((i: any) => i.area);
    assert.ok(areas.includes('email'), JSON.stringify(issues));
    assert.ok(areas.includes('store'));
    assert.ok(areas.includes('ai'));
    assert.match(issues.find((i: any) => i.area === 'email').title, /Broken mail/);
    assert.deepEqual((await c.get('/v1/system/health/summary')).body.errors >= 3, true);

    const { HealthService } = await import('../src/maintenance/health.service.js');
    OUTBOX.length = 0;
    const a1 = await app.get(HealthService).alert();
    assert.ok(a1.sent >= 1);
    const alertMail = OUTBOX.find((m) => m.to === 'owner@shop.test');
    assert.match(alertMail.subject, /problem\(s\) need attention/);
    assert.match(alertMail.text, /Store connection "Main shop" is failing/);
    assert.match(alertMail.text, /http:\/\/help\.test\/settings\/commerce/);
    const a2 = await app.get(HealthService).alert();
    assert.equal(a2.sent, 0, 'not again within a day');
    await db.updateTable('commerce_connections').set({ last_error: null }).execute();
  });

  it('pauses AI at the monthly budget: pipeline hands over, on-demand actions refuse', async () => {
    const id = await mail(good, 'rio@example.com', 'Do you ship to Peru?');
    const runs = Number((await db.selectFrom('ai_runs').select((eb: any) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    assert.ok(runs > 0);
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { monthlyBudget: 0.01 });
    const view = (await c.get(`/v1/stores/${storeId}/ai-settings`)).body;
    assert.ok(view.spentThisMonth >= 0.01, JSON.stringify(view));
    const id2 = await mail(good, 'sol@example.com', 'Do you ship to Chile?');
    const after = Number((await db.selectFrom('ai_runs').select((eb: any) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n);
    assert.equal(after, runs, 'no model calls past the budget');
    const conv = (await c.get(`/v1/conversations/${id2}`)).body;
    assert.equal(conv.needsHuman, true);
    const msgs = (await c.get(`/v1/conversations/${id2}/messages`)).body;
    assert.ok(msgs.some((m: any) => m.kind === 'event' && /AI paused/.test(m.text)));
    const d = await c.post(`/v1/conversations/${id}/ai-draft`, {});
    assert.equal(d.status, 402);
    assert.equal(d.body.error.code, 'ai_budget_reached');
    const issues = (await c.get('/v1/system/health')).body;
    assert.ok(issues.some((i: any) => i.area === 'budget' && i.severity === 'error'));
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { monthlyBudget: 0 });
  });

  it('translates a reply into the customer language and keeps what the agent wrote', async () => {
    const id = await mail(good, 'ute@example.com', 'Wo ist meine Bestellung?');
    await db.updateTable('conversations').set({ language: 'de' }).where('id', '=', id).execute();
    const tr = await c.post(`/v1/conversations/${id}/translate-reply`, { text: 'Ihr Paket ist unterwegs' });
    assert.equal(tr.status, 200, JSON.stringify(tr.body));
    assert.equal(tr.body.language, 'de');
    const sent = await c.post(`/v1/conversations/${id}/reply`, { text: 'Ihr Paket ist unterwegs.', originalText: '您的包裹已在路上。' });
    assert.equal(sent.body.originalText, '您的包裹已在路上。');
    const same = await c.post(`/v1/conversations/${id}/reply`, { text: 'Danke', originalText: 'Danke' });
    assert.equal(same.body.originalText, null, 'nothing stored when nothing was translated');
  });

  it('AI quality: acceptance per intent and knowledge gaps', async () => {
    const id = await mail(good, 'vic@example.com', 'What is your return policy?');
    const msgs = (await c.get(`/v1/conversations/${id}/messages`)).body;
    const draft = msgs.find((m: any) => m.kind === 'ai_draft');
    if (draft) await c.post(`/v1/conversations/${id}/drafts/${draft.id}/send`, {});
    const q = (await c.get(`/v1/reports/ai-quality?storeId=${storeId}`)).body;
    const rp = q.intents.find((i: any) => i.intent === 'return_policy');
    assert.ok(rp, JSON.stringify(q.intents));
    assert.equal(rp.tierA, true);
    assert.equal(rp.autoReplyReadiness, 'collecting');
    assert.ok(q.gaps.some((g: any) => /return policy/i.test(g.question)), JSON.stringify(q.gaps));
  });
});
