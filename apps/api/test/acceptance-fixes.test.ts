import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';
import { fakeModel, installFakes, shopifyOrder } from './fakes.js';

testEnv();

/**
 * Defects found in the real-environment acceptance run:
 * 1. Shopify order sync failed outright without read_customers; only static tokens.
 * 2. Knowledge entries synced before the embedding model was set were invisible to semantic search.
 * 3. On-demand drafts had no intent/tier in the AI run.
 */
describe('acceptance fixes', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  const orders = [shopifyOrder(24, 'ann@example.com', { shipped: true }), shopifyOrder(25, 'other@example.com')];
  let tokensIssued = 0;
  let validToken = '';
  const llm = installFakes();

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = async (url, init) => {
      const body = init.body ? JSON.parse(String(init.body)) : {};
      if (url.includes('noscope.myshopify.com/admin/oauth/access_token')) {
        if (body.client_id !== 'cid' || body.client_secret !== 'csecret') return new Response('{}', { status: 400 });
        validToken = `tok-${++tokensIssued}`;
        return new Response(JSON.stringify({ access_token: validToken, expires_in: 86399 }), { status: 200 });
      }
      if (url.includes('noscope.myshopify.com/admin/api/')) {
        if ((init.headers as Record<string, string>)['x-shopify-access-token'] !== validToken) return new Response('{}', { status: 401 });
        const q: string = body.query;
        const ok = (data: unknown) => new Response(JSON.stringify({ data }), { status: 200 });
        if (q.includes('shop {')) return ok({ shop: { name: 'No Scope Shop' } });
        if (q.includes('products(')) return ok({ products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } });
        if (q.includes('orders(')) {
          // App without protected customer data access.
          if (/\bemail\b|customer \{|shippingAddress/.test(q.replace(/query: \$q/, ''))) {
            return new Response(JSON.stringify({ errors: [{ message: 'This app is not approved to access the Customer object. Access denied.' }] }), { status: 200 });
          }
          const email = /email:"([^"]+)"/.exec(body.variables?.q ?? '')?.[1];
          const list = (email ? orders.filter((o) => o.email === email) : orders).map(({ email: _e, customer: _c, shippingAddress: _s, ...rest }) => rest);
          return ok({ orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: list } });
        }
      }
      return llm(url, init);
    };
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Fix Store' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@fix.test' } })).body;
  });
  after(async () => {
    await app?.close();
  });

  let connId: string;
  it('1: Shopify with client credentials and no customer scope still syncs, with a warning', async () => {
    const r = await c.post(`/v1/stores/${storeId}/commerce-connections`, { platform: 'shopify', baseUrl: 'noscope.myshopify.com', credentials: { clientId: 'cid', clientSecret: 'csecret' } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    connId = r.body.id;
    await drain(app);
    const conn = (await c.get(`/v1/commerce-connections?storeId=${storeId}`)).body[0];
    assert.ok(conn.lastSyncAt, 'sync finished');
    assert.match(conn.lastError, /^Warning: .*read_customers/);
    // Token expires (Shopify answers 401): a new one is fetched and the call succeeds.
    validToken = 'rotated-elsewhere';
    const s = await c.post(`/v1/commerce-connections/${connId}/sync?full=true`);
    assert.equal(s.status, 202);
    await drain(app);
    assert.ok(tokensIssued >= 2);
    assert.equal((await c.get(`/v1/commerce-connections?storeId=${storeId}`)).body[0].lastError.startsWith('Warning'), true);
  });

  it('1: orders found by email search are linked, and a later sync does not unlink them', async () => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'ann@example.com', to: 'help@fix.test', subject: 'Order?', text: 'hi', messageId: '<f1@x>' }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    const conv = (await c.get(`/v1/conversations/${r.body.conversationId}`)).body;
    let cust = (await c.get(`/v1/customers/${conv.customer.id}`)).body;
    assert.deepEqual(cust.orders.map((o: any) => o.number), ['#24']);
    await c.post(`/v1/commerce-connections/${connId}/sync?full=true`);
    await drain(app);
    cust = (await c.get(`/v1/customers/${conv.customer.id}`)).body;
    assert.deepEqual(cust.orders.map((o: any) => o.number), ['#24']);
    assert.equal(cust.orders[0].email, 'ann@example.com');
  });

  let articleId: string;
  it('2: entries added before the embedding model are still found, and get indexed when it is set', async () => {
    articleId = (await c.post('/v1/kb/articles', { storeId, title: 'Shipping to Singapore', body: 'We ship to Singapore in 3 business days, free above SGD 50.' })).body.id;
    await drain(app);
    await c.patch(`/v1/stores/${storeId}/ai-settings`, {
      enabled: true,
      main: { baseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'main-model' },
    });
    // One entry embedded with the new model, one not yet: both are searchable.
    const { DATABASE } = await import('../src/db/database.js');
    const db = app.get(DATABASE);
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { embedding: { baseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'embed-model' } });
    const mode0 = (await c.get(`/v1/kb/mode?storeId=${storeId}`)).body;
    assert.equal(mode0.mode, 'embedding');
    assert.equal(mode0.unindexed, 1);
    const hit0 = (await c.get(`/v1/kb/search?storeId=${storeId}&q=${encodeURIComponent('shipping singapore')}`)).body;
    assert.equal(hit0.hits[0]?.articleId, articleId, 'found by keyword fallback before indexing');
    await drain(app); // the reindex job queued by the settings change
    const chunk = await db.selectFrom('kb_chunks').select(['embedding_model']).where('article_id', '=', articleId).executeTakeFirstOrThrow();
    assert.equal(chunk.embedding_model, 'embed-model');
    assert.equal((await c.get(`/v1/kb/mode?storeId=${storeId}`)).body.unindexed, 0);
  });

  it('3: an on-demand draft on an untriaged conversation records intent and tier', async () => {
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { enabled: false });
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'zed@example.com', to: 'help@fix.test', subject: 'Size', text: 'What size should I get?', messageId: '<f2@x>' }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    const id = r.body.conversationId;
    assert.equal((await c.get(`/v1/conversations/${id}`)).body.intent, null);
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { enabled: true });
    fakeModel.fail = false;
    const d = await c.post(`/v1/conversations/${id}/ai-draft`, {});
    assert.equal(d.status, 201, JSON.stringify(d.body));
    const run = (await c.get(`/v1/ai-runs/${d.body.runId}`)).body;
    assert.equal(run.intent, 'sizing');
    assert.equal(run.tier, 'B');
    assert.equal((await c.get(`/v1/conversations/${id}`)).body.aiTier, 'B');
  });
});
