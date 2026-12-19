import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';
import { fakeModel, fakeShop, fakeTracking, installFakes, shopifyOrder } from './fakes.js';

testEnv();

describe('shipment status (17TRACK / AfterShip with the store’s key)', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = installFakes();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Track Store' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@track.test' } })).body;
    fakeShop.orders = [shopifyOrder(1001, 'ann@example.com', { shipped: true })];
    const conn = await c.post(`/v1/stores/${storeId}/commerce-connections`, { platform: 'shopify', baseUrl: 'hound.myshopify.com', credentials: { accessToken: 'shpat_x_1234' } });
    assert.equal(conn.status, 201, JSON.stringify(conn.body));
    await drain(app);
  });
  after(async () => {
    await app?.close();
  });

  it('is off by default; settings need a key, keep it masked, and test it', async () => {
    assert.deepEqual((await c.get(`/v1/stores/${storeId}/shipment-tracking`)).body, { provider: null, apiKey: null });
    assert.equal((await c.put(`/v1/stores/${storeId}/shipment-tracking`, { provider: '17track' })).status, 422);
    assert.equal((await c.put(`/v1/stores/${storeId}/shipment-tracking`, { provider: 'parcelpanda', apiKey: 'x' })).status, 422);
    const wrong = await c.put(`/v1/stores/${storeId}/shipment-tracking`, { provider: '17track', apiKey: 'wrong-key-0000' });
    assert.equal(wrong.body.apiKey, '••••0000');
    const bad = await c.post(`/v1/stores/${storeId}/shipment-tracking/test`, { number: 'JD0123456789' });
    assert.equal(bad.status, 422);
    assert.match(bad.body.error.message, /rejected the API key/);
    await c.put(`/v1/stores/${storeId}/shipment-tracking`, { provider: '17track', apiKey: fakeTracking.key });
    const kept = await c.put(`/v1/stores/${storeId}/shipment-tracking`, { provider: '17track', apiKey: '••••ey-1' });
    assert.equal(kept.status, 200, 'masked echo keeps the key');
    const ok = await c.post(`/v1/stores/${storeId}/shipment-tracking/test`, { number: 'JD0123456789' });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body.state, 'in_transit');
    assert.equal(ok.body.lastEvent.location, 'Leipzig, DE');
    assert.equal(ok.body.estimatedDelivery, '2026-12-21T00:00:00Z');
  });

  it('sends only the tracking number; the sidebar lookup is cached for an hour', async () => {
    await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'ann@example.com', to: 'help@track.test', subject: 'Hi', text: 'Hello', messageId: '<s0@x.test>' }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    const id = (await c.get(`/v1/customers?storeId=${storeId}&q=ann@example.com`)).body.data[0].id;
    await c.post(`/v1/customers/${id}/refresh-orders`);
    const first = await c.get(`/v1/customers/${id}/shipments`);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.JD0123456789.state, 'in_transit');
    // Everything sent to 17TRACK so far (key test and lookups): the number, nothing else.
    const sent = fakeTracking.requests.filter((r) => r.url.includes('17track')).map((r) => r.body);
    assert.ok(sent.length >= 2);
    for (const b of sent) assert.deepEqual(b, [{ number: 'JD0123456789' }], 'nothing but the number');
    const n = fakeTracking.requests.length;
    await c.get(`/v1/customers/${id}/shipments`);
    assert.equal(fakeTracking.requests.length, n, 'served from cache');
  });

  it('the AI order tool sees the live status, and the trust centre names the service', async () => {
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { enabled: true, main: { baseUrl: 'https://llm.test/v1', apiKey: 'sk-1', model: 'main-model' }, fast: { baseUrl: 'https://llm.test/v1', apiKey: 'sk-1', model: 'fast-model' } });
    fakeModel.requests.length = 0;
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'ann@example.com', to: 'help@track.test', subject: 'Order', text: 'Where is my order #1001?', messageId: '<s1@x.test>' }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    assert.equal(r.status, 202);
    await drain(app);
    const toolMessages = fakeModel.requests.flatMap((q) => (q.body.messages ?? []).filter((m: any) => m.role === 'tool'));
    const order = toolMessages.map((m: any) => JSON.parse(m.content)).find((x: any) => x.number === '#1001');
    assert.ok(order, 'get_order ran');
    assert.equal(order.tracking[0].shipment.state, 'in_transit');
    assert.equal(order.tracking[0].shipment.via, '17track');
    const trust = (await c.get(`/v1/stores/${storeId}/ai-trust`)).body;
    assert.equal(trust.settings.shipmentProvider, '17track');
  });

  it('AfterShip: creates the tracking with the carrier slug, then reads checkpoints; turning off clears the cache', async () => {
    await c.put(`/v1/stores/${storeId}/shipment-tracking`, { provider: 'aftership', apiKey: fakeTracking.key });
    fakeTracking.requests.length = 0;
    const first = await c.post(`/v1/stores/${storeId}/shipment-tracking/test`, { number: '1Z999AA10123456784' });
    assert.equal(first.body.state, 'pending');
    assert.deepEqual(fakeTracking.requests.at(-1)!.body, { tracking_number: '1Z999AA10123456784', slug: 'ups' });
    const second = await c.post(`/v1/stores/${storeId}/shipment-tracking/test`, { number: '1Z999AA10123456784' });
    assert.equal(second.body.state, 'out_for_delivery');
    assert.equal(second.body.lastEvent.location, 'Austin, TX');
    await c.put(`/v1/stores/${storeId}/shipment-tracking`, { provider: null });
    const id = (await c.get(`/v1/customers?storeId=${storeId}&q=ann@example.com`)).body.data[0].id;
    assert.deepEqual((await c.get(`/v1/customers/${id}/shipments`)).body, { JD0123456789: null });
  });
});
