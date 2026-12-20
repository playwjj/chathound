import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { macroScore, terms } from '../src/copilot/copilot.service.js';
import { DATABASE } from '../src/db/database.js';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';
import { fakeModel, fakeShop, fakeTracking, installFakes, shopifyOrder } from './fakes.js';

testEnv();

describe('copilot matching', () => {
  it('scores canned responses by name, tags, body and intent', () => {
    const msg = terms('Where is my parcel? Tracking says delivered but nothing arrived');
    const parcel = macroScore(msg, 'order_status', { name: 'Parcel marked delivered', body: 'Sorry {{customer.first_name}}, please check with neighbours…', tags: ['order_status'] });
    const gift = macroScore(msg, 'order_status', { name: 'Gift wrapping', body: 'We wrap gifts for $3.', tags: [] });
    assert.ok(parcel >= 8, String(parcel));
    assert.equal(gift, 0);
    assert.ok(terms('我的包裹到哪了').has('包裹'));
  });
});

describe('copilot panel', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  let seq = 0;
  const mail = async (subject: string, text: string) => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'ann@example.com', to: 'help@pilot.test', subject, text, messageId: `<cp${++seq}@x.test>` }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    await drain(app);
    return r.body.conversationId as string;
  };

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = installFakes();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Pilot Store' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@pilot.test' } })).body;
    const delivered = shopifyOrder(1001, 'ann@example.com', { shipped: true });
    delivered.fulfillments[0]!.trackingInfo[0]!.number = 'JD0000000001D';
    const stalled = shopifyOrder(1003, 'ann@example.com', { shipped: true });
    stalled.fulfillments[0]!.trackingInfo[0]!.number = 'OLD000000003';
    fakeShop.orders = [delivered, shopifyOrder(1002, 'ann@example.com'), stalled];
    await c.post(`/v1/stores/${storeId}/commerce-connections`, { platform: 'shopify', baseUrl: 'hound.myshopify.com', credentials: { accessToken: 'shpat_x_1234' } });
    await c.put(`/v1/stores/${storeId}/shipment-tracking`, { provider: '17track', apiKey: fakeTracking.key });
    await c.post('/v1/macros', { storeId, name: 'Parcel marked delivered', body: 'Hi {{customer.first_name}}, the carrier marked it delivered. Could you check with neighbours?', tags: ['order_status'] });
    await c.post('/v1/macros', { storeId, name: 'Gift wrapping', body: 'We wrap gifts for $3.' });
    await c.post('/v1/kb/articles', { storeId, title: 'Missing parcels', body: 'If a parcel shows delivered but has not arrived, check with neighbours and wait 24 hours before contacting us.', isPublic: true });
    await c.post('/v1/kb/articles', { storeId, title: 'Gift cards', body: 'Gift cards never expire.' });
    await drain(app);
    await c.put(`/v1/help-center?storeId=${storeId}`, { slug: 'pilot', enabled: true });
    await drain(app);
  });
  after(async () => {
    await app?.close();
  });

  it('flags a delivered parcel the customer asks about, an unshipped order and a stalled parcel', async () => {
    const first = await mail('Hello', 'Hi there');
    const customerId = (await c.get(`/v1/conversations/${first}`)).body.customer.id;
    await c.post(`/v1/customers/${customerId}/refresh-orders`);
    const id = await mail('Where is it', 'Where is my parcel? Tracking says delivered but nothing arrived.');
    const r = await c.get(`/v1/conversations/${id}/copilot`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const kinds = r.body.alerts.map((a: any) => `${a.kind}:${a.orderNumber ?? ''}`);
    assert.ok(kinds.includes('delivered_but_asking:#1001'), kinds.join());
    assert.ok(kinds.includes('not_shipped:#1002'), kinds.join());
    assert.ok(kinds.includes('shipment_stalled:#1003'), kinds.join());
    const stalled = r.body.alerts.find((a: any) => a.kind === 'shipment_stalled');
    assert.ok(stalled.data.days >= 9 && stalled.data.days <= 10, String(stalled.data.days));
    assert.equal(stalled.trackingNumber, 'OLD000000003');
  });

  it('suggests the fitting canned response and article, with the public link', async () => {
    const id = await mail('Lost', 'My parcel was delivered but it never arrived');
    const r = (await c.get(`/v1/conversations/${id}/copilot`)).body;
    assert.deepEqual(r.macros.map((m: any) => m.name), ['Parcel marked delivered']);
    assert.equal(r.articles[0].title, 'Missing parcels');
    assert.match(r.articles[0].url, /\/help\/pilot\/a\/missing-parcels$/);
    assert.ok(!r.articles.some((a: any) => a.title === 'Gift cards'));
  });

  it('hints at repeat contact, an earlier bad rating and a close SLA deadline', async () => {
    const id = await mail('Again', 'Still waiting for an answer');
    const db = app.get(DATABASE);
    const conv = await db.selectFrom('conversations').select(['customer_id', 'store_id']).where('id', '=', id).executeTakeFirstOrThrow();
    const other = await db.selectFrom('conversations').select('id').where('customer_id', '=', conv.customer_id).where('id', '!=', id).executeTakeFirstOrThrow();
    await db
      .insertInto('csat_surveys')
      .values({ id: 'CSAT0000000000000000000001', store_id: conv.store_id, conversation_id: other.id, customer_id: conv.customer_id, assignee_id: null, token_hash: 'x'.repeat(64), email: 'ann@example.com', status: 'answered', rating: 1, comment: null, created_at: new Date(), sent_at: new Date(), responded_at: new Date() })
      .execute();
    await db.updateTable('conversations').set({ sla_due_at: new Date(Date.now() + 10 * 60_000), sla_breached_at: null }).where('id', '=', id).execute();
    const r = (await c.get(`/v1/conversations/${id}/copilot`)).body;
    const by = (k: string) => r.alerts.find((a: any) => a.kind === k);
    assert.ok(by('repeat_contact').data.count >= 3);
    assert.equal(by('low_csat').data.rating, 1);
    assert.ok(by('sla_due').data.minutes <= 10);
    // Overdue but not stamped yet: breached. Breached earlier and answered since: nothing.
    await db.updateTable('conversations').set({ sla_due_at: new Date(Date.now() - 60_000), sla_breached_at: null }).where('id', '=', id).execute();
    const r2 = (await c.get(`/v1/conversations/${id}/copilot`)).body;
    assert.ok(r2.alerts.some((a: any) => a.kind === 'sla_breached'));
    await db.updateTable('conversations').set({ sla_due_at: null, sla_breached_at: new Date() }).where('id', '=', id).execute();
    const r3 = (await c.get(`/v1/conversations/${id}/copilot`)).body;
    assert.ok(!r3.alerts.some((a: any) => a.kind === 'sla_breached' || a.kind === 'sla_due'));
  });

  it('never calls the embedding model, even when the store has one', async () => {
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { enabled: true, main: { baseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'main-model' }, embedding: { baseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'embed-model' } });
    await drain(app);
    const id = await mail('Parcel', 'My parcel says delivered but it never arrived');
    await drain(app);
    fakeModel.requests.length = 0;
    const r = (await c.get(`/v1/conversations/${id}/copilot`)).body;
    assert.equal(r.articles[0]?.title, 'Missing parcels');
    assert.equal(fakeModel.requests.length, 0, JSON.stringify(fakeModel.requests.map((x) => x.path)));
  });

  it('agents without access to the store get 404', async () => {
    const id = await mail('x', 'y');
    const otherStore = (await c.post('/v1/stores', { name: 'Elsewhere' })).body.id;
    const agentRole = (await c.get('/v1/roles')).body.find((r: any) => r.code === 'agent').id;
    const u = await c.post('/v1/users', { username: 'otheragent', displayName: 'Other', password: 'Kestrel7413x', roleIds: [agentRole], storeIds: [otherStore] });
    assert.equal(u.status, 201, JSON.stringify(u.body));
    const o = new Client(base);
    await o.login('otheragent', 'Kestrel7413x');
    assert.equal((await o.get(`/v1/conversations/${id}/copilot`)).status, 404);
  });
});
