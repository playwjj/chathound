import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

/** A small fake of the CatalogHound API (same shapes as its OpenAPI views). */
const CH = 'https://pim.test';
const state = {
  perms: ['catalog.read', 'inventory.read', 'orders.read', 'customers.read', 'webhooks.manage'],
  subs: [] as any[],
  orders: [
    {
      id: 'O1',
      name: '#2001',
      email: 'ivy@example.com',
      customerName: 'Ivy',
      customerId: 'C1',
      currency: 'EUR',
      financialStatus: 'paid',
      fulfillmentStatus: 'fulfilled',
      cancelledAt: null,
      totalPrice: '89.90',
      placedAt: new Date(Date.now() - 2 * 86400_000).toISOString(),
      updatedAt: new Date().toISOString(),
      shippingAddress: { firstName: 'Ivy', lastName: 'Lee', city: 'Lyon', countryCodeV2: 'FR' },
      lineItems: [{ sku: 'JK-M', title: 'Rain Jacket M', quantity: 1, price: '89.90' }],
      fulfillments: [{ status: 'success', trackingCompany: 'Colissimo', trackingNumber: '6A123', trackingUrl: 'https://track.test/6A123' }],
    },
  ],
};

function chFetch(url: string, init: RequestInit): Response | null {
  if (!url.startsWith(CH)) return null;
  const auth = (init.headers as Record<string, string>).authorization;
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
  if (auth !== 'Bearer chk_good') return json({ error: { code: 'unauthorized' } }, 401);
  const u = new URL(url);
  const p = u.pathname.replace(/^\/v1/, '');
  if (p === '/auth/me') return json({ kind: 'token', name: 'token:chathound', permissions: state.perms });
  if (p === '/orders') {
    const q = (u.searchParams.get('q') ?? '').toLowerCase();
    const rows = state.orders.filter((o) => !q || o.email.includes(q) || o.name.includes(q)).map(({ lineItems: _l, fulfillments: _f, ...rest }) => rest);
    return json({ data: rows, page: 1, pageSize: 50, total: rows.length });
  }
  if (p.startsWith('/orders/')) {
    const o = state.orders.find((x) => x.id === p.split('/')[2]);
    return o ? json(o) : json({ error: { code: 'not_found' } }, 404);
  }
  if (p === '/products') {
    const q = (u.searchParams.get('q') ?? '').toLowerCase();
    const rows = !q || 'rain jacket'.includes(q) ? [{ id: 'P1', name: 'Rain Jacket', status: 'published', prices: [{ variantId: 'V1', sku: 'JK-M', currency: 'EUR', amount: '89.90' }] }] : [];
    return json({ data: rows, page: 1, pageSize: 50, total: rows.length });
  }
  if (p === '/products/P1/published') {
    return json({
      id: 'P1',
      name: 'Rain Jacket',
      brand: 'Hound',
      category: { id: 'K1', name: 'Jackets' },
      description: '<p>Waterproof <b>3-layer</b> shell.</p>',
      attributes: { waterproof_rating: '20000 mm', material: 'Recycled nylon' },
      variants: [{ id: 'V1', sku: 'JK-M', title: null, optionValues: { Size: 'M' } }],
    });
  }
  if (p === '/inventory/skus/JK-M') return json({ sku: 'JK-M', totals: { available: 7, onHand: 8, incoming: 20 }, eta: '2027-01-15T00:00:00Z' });
  if (p === '/webhook-subscriptions' && init.method === 'GET') return json(state.subs);
  if (p === '/webhook-subscriptions' && init.method === 'POST') {
    const body = JSON.parse(String(init.body));
    const sub = { id: 'W1', url: body.url, topics: body.topics };
    state.subs.push(sub);
    return json({ ...sub, secret: 'whsec_from_cataloghound' }, 201);
  }
  return json({ error: { code: 'not_found' } }, 404);
}

describe('CatalogHound integration', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let conn: any;

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = async (url, init) => chFetch(url, init) ?? new Response('nope', { status: 404 });
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Stack Store' })).body.id;
  });
  after(async () => {
    await app?.close();
  });

  it('checks the token and its permissions before connecting', async () => {
    const bad = await c.post(`/v1/stores/${storeId}/commerce-connections`, { platform: 'cataloghound', baseUrl: CH, credentials: { apiToken: 'chk_wrong' } });
    assert.equal(bad.status, 422);
    assert.match(bad.body.error.message, /refused the API token/);
    state.perms = ['catalog.read'];
    const weak = await c.post(`/v1/stores/${storeId}/commerce-connections`, { platform: 'cataloghound', baseUrl: CH, credentials: { apiToken: 'chk_good' } });
    assert.match(weak.body.error.message, /lacks: inventory\.read, orders\.read, customers\.read/);
    state.perms = ['catalog.read', 'inventory.read', 'orders.read', 'customers.read', 'webhooks.manage'];
    const ok = await c.post(`/v1/stores/${storeId}/commerce-connections`, { platform: 'cataloghound', baseUrl: CH, credentials: { apiToken: 'chk_good' } });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    conn = ok.body;
    await drain(app);
  });

  it('published products land in the knowledge base with price, stock and specs', async () => {
    const kb = (await c.get(`/v1/kb/articles?storeId=${storeId}&source=product`)).body;
    assert.equal(kb.total, 1);
    const a = kb.data[0];
    assert.equal(a.title, 'Rain Jacket');
    assert.match(a.body, /Waterproof 3-layer shell\./);
    assert.match(a.body, /waterproof_rating: 20000 mm/);
    assert.match(a.body, /- M \(SKU JK-M\): 89\.90 EUR, 7 in stock/);
    assert.match(a.body, /Brand: Hound/);
  });

  it('orders (with tracking) show up for the customer', async () => {
    const email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@stack.test' } })).body;
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'ivy@example.com', to: 'help@stack.test', subject: 'Jacket', text: 'Where is it?', messageId: '<ch1@x>' }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    const conv = (await c.get(`/v1/conversations/${r.body.conversationId}`)).body;
    const cust = (await c.get(`/v1/customers/${conv.customer.id}`)).body;
    assert.equal(cust.orders.length, 1);
    const o = cust.orders[0];
    assert.deepEqual([o.number, o.total, o.currency, o.fulfillmentStatus], ['#2001', '89.90', 'EUR', 'fulfilled']);
    assert.deepEqual(o.tracking[0], { carrier: 'Colissimo', number: '6A123', url: 'https://track.test/6A123', status: 'success', urlSource: 'store' });
    assert.equal(o.adminUrl, 'https://pim.test/orders/O1');
    assert.equal(o.shippingAddress.country, 'FR');
  });

  it('registers a CatalogHound webhook and accepts only correctly signed deliveries', async () => {
    const reg = await c.post(`/v1/commerce-connections/${conn.id}/register-webhooks`);
    assert.equal(reg.status, 200, JSON.stringify(reg.body));
    assert.equal(state.subs[0].url, conn.webhookUrl);
    const view = (await c.get(`/v1/commerce-connections?storeId=${storeId}`)).body[0];
    assert.equal(view.credentials.webhookSecret, '••••ound');

    const updated = { ...state.orders[0], fulfillmentStatus: 'fulfilled', fulfillments: [{ status: 'delivered', trackingCompany: 'Colissimo', trackingNumber: '6A123', trackingUrl: 'https://track.test/6A123' }] };
    const body = JSON.stringify({ id: 'evt_9', topic: 'order.updated', createdAt: new Date().toISOString(), data: updated });
    const ts = Math.floor(Date.now() / 1000);
    const sig = (secret: string, t = ts) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
    const send = (signature: string, topic = 'order.updated') =>
      new Client(base).req('POST', new URL(conn.webhookUrl).pathname, body, { 'content-type': 'application/json', 'x-cataloghound-topic': topic, 'x-cataloghound-signature': signature });
    assert.equal((await send(sig('wrong'))).status, 401);
    assert.equal((await send(sig('whsec_from_cataloghound', ts - 7200))).status, 401, 'stale timestamp');
    assert.equal((await send(sig('whsec_from_cataloghound'))).status, 200);
    const cust = (await c.get(`/v1/customers?q=ivy`)).body.data[0];
    const detail = (await c.get(`/v1/customers/${cust.id}`)).body;
    assert.equal(detail.orders[0].tracking[0].status, 'delivered');

    const p = await send(sig('whsec_from_cataloghound'), 'product.published');
    assert.equal(p.status, 200);
    const jobs = (await c.get('/v1/jobs?type=commerce.sync_products&status=queued')).body;
    assert.equal(jobs.total, 1, 'product change queues a knowledge refresh');
  });

  it('live stock: by SKU, by product name, and an honest miss', async () => {
    const { CatalogHoundConnector } = await import('../src/commerce/cataloghound.js');
    const conn = new CatalogHoundConnector(CH, { apiToken: 'chk_good' }, async (url, init) => chFetch(url, init) ?? new Response('nope', { status: 404 }));
    const bySku = await conn.stock('JK-M');
    assert.deepEqual(bySku, [{ sku: 'JK-M', title: null, available: 7, onHand: 8, incoming: 20, eta: '2027-01-15' }]);
    const byName = await conn.stock('Rain Jacket');
    assert.equal(byName.length, 1);
    assert.equal(byName[0]!.sku, 'JK-M');
    assert.match(byName[0]!.title!, /Rain Jacket/);
    assert.equal(byName[0]!.available, 7);
    assert.deepEqual(await conn.stock('NOPE-404'), []);
  });
});
