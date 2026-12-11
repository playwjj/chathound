import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';
import { fakeShop, installFakes, shopifyOrder } from './fakes.js';

testEnv();

describe('SLA, order-amount routing, AI rewrite', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  let seq = 0;
  let SlaService: any;
  let db: any;

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = installFakes();
    ({ app, base } = await startApp());
    ({ SlaService } = await import('../src/automation/sla.service.js'));
    const { DATABASE } = await import('../src/db/database.js');
    db = app.get(DATABASE);
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'SLA Store', timezone: 'UTC' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@sla.test' } })).body;
  });
  after(async () => {
    await app?.close();
  });

  const mail = async (from: string, text: string, subject = 'Q') => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from, to: 'help@sla.test', subject, text, messageId: `<s${++seq}@x>` }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    return r.body.conversationId as string;
  };
  const setAuto = async (patch: Record<string, unknown>) => {
    const store = (await c.get(`/v1/stores/${storeId}`)).body;
    const r = await c.patch(`/v1/stores/${storeId}`, { autoReply: { ...store.autoReply, ...patch }, ...(patch.businessHours ? {} : {}) });
    return r;
  };

  it('validates SLA settings', async () => {
    assert.equal((await setAuto({ sla: { enabled: true, minutes: 0, priority: 'high', assignTo: null } })).status, 422);
    assert.equal((await setAuto({ sla: { enabled: true, minutes: 30, priority: 'low', assignTo: null } })).status, 422);
    assert.equal((await setAuto({ sla: { enabled: true, minutes: 30, priority: 'urgent', assignTo: 'nobody' } })).status, 422);
    assert.equal((await setAuto({ sla: { enabled: true, minutes: 30, priority: 'urgent', assignTo: null } })).status, 200);
  });

  it('a wait starts on a customer message, ends on a reply, escalates once when missed', async () => {
    const id = await mail('kim@example.com', 'Hello?');
    let conv = (await c.get(`/v1/conversations/${id}`)).body;
    const due = new Date(conv.sla.dueAt).getTime();
    assert.ok(Math.abs(due - (Date.now() + 30 * 60_000)) < 60_000);
    // A follow-up in the same thread while waiting keeps the first due time.
    assert.equal(await mail('kim@example.com', 'Anyone?', `Re: Q [#${conv.number}]`), id);
    assert.equal(new Date((await c.get(`/v1/conversations/${id}`)).body.sla.dueAt).getTime(), due);

    const sla = app.get(SlaService);
    assert.equal(await sla.checkDue(new Date(due - 1000)), 0);
    assert.equal(await sla.checkDue(new Date(due + 1000)), 1);
    assert.equal(await sla.checkDue(new Date(due + 60_000)), 0, 'escalated once');
    conv = (await c.get(`/v1/conversations/${id}`)).body;
    assert.equal(conv.sla.breached, true);
    assert.equal(conv.priority, 'urgent');
    assert.equal(conv.needsHuman, true);
    assert.ok(conv.tags.includes('sla-breached'));

    await c.post(`/v1/conversations/${id}/reply`, { text: 'Sorry for the wait!' });
    await drain(app);
    conv = (await c.get(`/v1/conversations/${id}`)).body;
    assert.equal(conv.sla.dueAt, null);
    assert.equal(conv.sla.breached, false);
    const team = (await c.get(`/v1/reports/team?storeId=${storeId}`)).body;
    assert.equal(team.conversations.slaBreached, 1);
  });

  it('the clock stops outside business hours', async () => {
    const { addBusinessMinutes } = await import('../src/stores/business-hours.js');
    // Mon-Fri 09:00-17:00 UTC. Friday 16:30 + 60 business minutes = Monday 09:30.
    const hours = { enabled: true, days: Object.fromEntries(['1', '2', '3', '4', '5'].map((d) => [d, [{ start: '09:00', end: '17:00' }]])) };
    const due = addBusinessMinutes(hours, 'UTC', new Date('2026-12-11T16:30:00Z'), 60);
    assert.equal(due.toISOString(), '2026-12-14T09:30:00.000Z');
  });

  it('rules can route by order amount', async () => {
    fakeShop.orders = [shopifyOrder(5001, 'big@example.com'), shopifyOrder(5002, 'small@example.com')];
    fakeShop.orders[0]!.totalPriceSet.shopMoney.amount = '480.00';
    fakeShop.orders[1]!.totalPriceSet.shopMoney.amount = '20.00';
    await c.post(`/v1/stores/${storeId}/commerce-connections`, { platform: 'shopify', baseUrl: 'hound.myshopify.com', credentials: { accessToken: 'shpat_x' } });
    await drain(app);
    const r = await c.post('/v1/automation-rules', { storeId, name: 'VIP orders', conditions: { orderTotalMin: 300 }, actions: { addTags: ['vip'], priority: 'high' } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const big = await mail('big@example.com', 'Question about my order');
    const small = await mail('small@example.com', 'Question about my order');
    assert.deepEqual((await c.get(`/v1/conversations/${big}`)).body.tags.filter((t: string) => t === 'vip'), ['vip']);
    assert.deepEqual((await c.get(`/v1/conversations/${small}`)).body.tags.filter((t: string) => t === 'vip'), []);
  });

  it('AI rewrite returns edited text and records a run', async () => {
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { enabled: true, main: { baseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'main-model' } });
    const id = await mail('lee@example.com', 'hi');
    const r = await c.post(`/v1/conversations/${id}/rewrite`, { text: 'ur order shipd yesterday, tracking JD01', style: 'shorter' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.text, /^Edited \(shorter\): ur order shipd yesterday, tracking JD01/);
    assert.equal((await c.post(`/v1/conversations/${id}/rewrite`, { text: 'x', style: 'pirate' })).status, 422);
    const runs = (await c.get(`/v1/ai-runs?conversationId=${id}&purpose=rewrite`)).body;
    assert.equal(runs.data[0].disposition, 'rewritten');
  });
});
