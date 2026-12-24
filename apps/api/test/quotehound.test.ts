import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { identityHash } from '../src/widget/identity.js';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

const QH = 'https://trade.test';
const TOKEN = 'a-token-that-is-long-enough-for-this';
const quote = (over: Record<string, unknown> = {}) => ({
  number: 'Q-2026-0007', kind: 'bulk', status: 'quoted', stage: null, currency: 'USD', total: '2000.0000', validUntil: '2099-01-01',
  createdAt: '2026-12-01T08:00:00.000Z', quotedAt: '2026-12-02T08:00:00.000Z', adminUrl: `${QH}/admin/quotes/7`, ...over,
});
/** What QuoteHound holds, was told, and how it feels today. */
const state = { quotes: [quote()] as any[], asked: [] as string[], told: [] as any[], down: 0 };

function qhFetch(url: string, init: RequestInit): Response {
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } });
  const u = new URL(url);
  if (u.origin !== QH) return json({}, 404);
  if (state.down) return json({}, state.down);
  if ((init.headers as Record<string, string>).authorization !== `Bearer ${TOKEN}`) return json({ message: 'The token is not valid' }, 401);
  if (u.pathname === '/api/chathound') return json({ app: 'quotehound', siteName: 'Trade Shop' });
  if (u.pathname === '/api/chathound/quotes') {
    state.asked.push(u.searchParams.get('email')!);
    return json({ quotes: u.searchParams.get('email') === 'ann@acme.test' ? state.quotes : [] });
  }
  if (u.pathname === '/api/chathound/conversations' && init.method === 'POST') {
    state.told.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 204 });
  }
  return json({}, 404);
}

describe('QuoteHound integration', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  let conn: any;
  let n = 0;

  const write = async (from: string, channel = email, extra: Record<string, string> = {}) => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${channel.publicKey}`, rawEmail({ from, to: channel.settings.address, subject: 'Private subject', text: 'Private text', messageId: `<qh${++n}@x>`, ...extra }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${channel.inboundSecret}`,
    });
    assert.ok(r.body.conversationId, JSON.stringify(r.body));
    await settle();
    return (await c.get(`/v1/conversations/${r.body.conversationId}`)).body;
  };
  /** Events are handled in the background, then the jobs they queue. */
  const settle = async () => {
    for (let i = 0; i < 3; i++) {
      await new Promise((r) => setTimeout(r, 60));
      await drain(app);
    }
  };
  const quotations = async (customerId: string) => (await c.get(`/v1/customers/${customerId}/quotations`)).body;
  const connect = (credentials: Record<string, string>, store = storeId, baseUrl = QH) => c.post(`/v1/stores/${store}/commerce-connections`, { platform: 'quotehound', baseUrl, credentials });

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = async (url, init) => qhFetch(url, init);
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Trade' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@trade.test' } })).body;
  });
  beforeEach(() => {
    state.down = 0;
    state.told = [];
    state.asked = [];
  });
  after(async () => {
    await app?.close();
  });

  it('checks address and token before connecting', async () => {
    const conv = await write('early@acme.test');
    assert.deepEqual(await quotations(conv.customer.id), { connected: false, quotations: [], error: null });
    assert.match((await connect({ apiToken: 'short' })).body.error.message, /at least 32 characters/);
    assert.match((await connect({ apiToken: 'x'.repeat(40) })).body.error.message, /refused the token/);
    assert.match((await connect({ apiToken: TOKEN }, storeId, 'https://other.test')).body.error.message, /version 1\.1 or later/);
    const ok = await connect({ apiToken: TOKEN });
    assert.equal(ok.status, 201, JSON.stringify(ok.body));
    conn = ok.body;
    assert.equal(conn.name, 'Trade Shop');
    assert.ok(!JSON.stringify(conn).includes(TOKEN));
    await settle();
    assert.equal((await c.get(`/v1/commerce-connections?storeId=${storeId}`)).body[0].lastError, null, 'the periodic sync has nothing to complain about');
    assert.equal((await c.post(`/v1/commerce-connections/${conn.id}/register-webhooks`)).status, 422);
  });

  it('agents see the quotations of the customer, live, and never as orders', async () => {
    const conv = await write('Ann <ann@acme.test>');
    const q = (await quotations(conv.customer.id)).quotations;
    assert.deepEqual([q[0].number, q[0].status, q[0].total, q[0].currency, q[0].adminUrl], ['Q-2026-0007', 'quoted', '2000.0000', 'USD', `${QH}/admin/quotes/7`]);
    state.quotes = [quote({ status: 'accepted', stage: 'shipped' }), quote({ number: 'Q-2026-0009', status: 'pending', total: null, createdAt: '2026-12-20T08:00:00.000Z', adminUrl: 'javascript:alert(1)' })];
    const later = (await quotations(conv.customer.id)).quotations;
    assert.deepEqual(later.map((x: any) => [x.number, x.status, x.total, x.adminUrl]), [['Q-2026-0009', 'pending', null, null], ['Q-2026-0007', 'shipped', '2000.0000', `${QH}/admin/quotes/7`]]);
    assert.deepEqual((await c.get(`/v1/customers/${conv.customer.id}`)).body.orders, []);
  });

  it('tells QuoteHound once per conversation, without subject and text', async () => {
    const conv = await write('Cy <cy@acme.test>');
    assert.equal(state.told.length, 1);
    const { startedAt, ...rest } = state.told[0];
    assert.deepEqual(rest, { id: conv.id, number: conv.number, channel: 'email', email: 'cy@acme.test', url: `http://help.test/inbox/${conv.id}` });
    assert.equal(new Date(startedAt).toISOString(), new Date(conv.createdAt).toISOString());
    await c.post(`/v1/conversations/${conv.id}/messages`, { text: 'Hello' });
    await settle();
    assert.equal(state.told.length, 1, 'more messages are no news');
  });

  it('a problem at QuoteHound is shown, and the report is not lost', async () => {
    state.down = 503;
    const conv = await write('dee@acme.test');
    const r = await quotations(conv.customer.id);
    assert.deepEqual([r.connected, r.quotations], [true, []]);
    assert.match(r.error, /HTTP 503/);
    assert.equal(state.told.length, 0);
    state.down = 0;
    const { DATABASE } = await import('../src/db/database.js');
    await (app.get(DATABASE) as any).updateTable('jobs').set({ run_after: new Date(0) }).where('type', '=', 'quotehound.report_conversation').where('status', '=', 'queued').execute();
    await settle();
    assert.deepEqual(state.told.map((t) => t.email), ['dee@acme.test']);
  });

  it('an address typed into the chat gets nothing; a signed one does', async () => {
    const widget = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'widget', name: 'Chat' })).body;
    const secret = (await c.post(`/v1/channels/${widget.id}/rotate-identity-secret`)).body.identitySecret;
    assert.ok(secret);
    const v = new Client(base);
    const h = { 'x-visitor-token': (await v.post(`/v1/widget/${widget.publicKey}/session`, {})).body.visitorToken };
    const say = async (text: string): Promise<string> => {
      const r = await v.req('POST', `/v1/widget/${widget.publicKey}/messages`, { text }, h);
      assert.ok(r.status < 300, JSON.stringify(r.body));
      await settle();
      return r.body.conversationId;
    };
    await v.req('POST', `/v1/widget/${widget.publicKey}/identify`, { email: 'ann@acme.test' }, h);
    const id = await say('What was my price?');
    assert.ok(id);
    const conv = (await c.get(`/v1/conversations/${id}`)).body;
    const got = await quotations(conv.customer.id);
    assert.deepEqual([got.connected, got.quotations, state.asked, state.told], [true, [], [], []]);

    const expires = Math.floor(Date.now() / 1000) + 3600;
    const r = await v.req('POST', `/v1/widget/${widget.publicKey}/identify`, { email: 'ann@acme.test', expires, identifierHash: identityHash(secret, 'ann@acme.test', expires) }, h);
    assert.equal(r.body.verified, true);
    await say('It is me');
    assert.deepEqual(state.told.map((t) => [t.id, t.channel, t.email]), [[conv.id, 'widget', 'ann@acme.test']]);
    const now = (await c.get(`/v1/conversations/${conv.id}`)).body;
    assert.equal((await quotations(now.customer.id)).quotations.length, 2);
  });

  it('other stores stay out of it, and so does a paused connection', async () => {
    const other = (await c.post('/v1/stores', { name: 'Retail' })).body.id;
    const mail = (await c.post(`/v1/stores/${other}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@retail.test' } })).body;
    const conv = await write('ann@acme.test', mail);
    assert.equal((await quotations(conv.customer.id)).connected, false);
    await c.patch(`/v1/commerce-connections/${conn.id}`, { status: 'paused' });
    const paused = await write('eve@acme.test');
    assert.equal((await quotations(paused.customer.id)).connected, false);
    assert.deepEqual([state.told, state.asked], [[], []]);
    await c.patch(`/v1/commerce-connections/${conn.id}`, { status: 'active' });
  });

  it('erasing a customer and removing the connection leave nothing behind', async () => {
    const { DATABASE } = await import('../src/db/database.js');
    const known = async () => Number((await (app.get(DATABASE) as any).selectFrom('external_mappings').select((eb: any) => eb.fn.countAll().as('n')).where('entity_type', '=', 'reported_conversation').executeTakeFirst()).n);
    const conv = await write('fay@acme.test');
    const before = await known();
    assert.ok(before > 1);
    assert.equal((await c.post(`/v1/customers/${conv.customer.id}/erase`, { confirm: 'fay@acme.test' })).status, 200);
    assert.equal(await known(), before - 1);
    assert.equal((await c.del(`/v1/commerce-connections/${conn.id}`)).status, 204);
    assert.equal(await known(), 0);
  });
});
