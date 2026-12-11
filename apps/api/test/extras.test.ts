import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('webhooks, mentions, widget read state', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  const received: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  let hookStatus = 200;

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = async (url, init) => {
      if (url.startsWith('https://hooks.test/')) {
        received.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
        return new Response('', { status: hookStatus });
      }
      return new Response('nope', { status: 404 });
    };
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'S' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@s.test' } })).body;
  });
  after(async () => {
    await app?.close();
  });

  const inbound = async (from: string, id: string) => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from, to: 'help@s.test', subject: 'Hi', text: 'Hello there', messageId: id }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    return r.body.conversationId as string;
  };

  let secret: string;
  let convId: string;
  it('delivers signed events to subscribed webhooks', async () => {
    assert.equal((await c.post('/v1/webhooks', { url: 'ftp://x', events: ['message.created'] })).status, 422);
    assert.equal((await c.post('/v1/webhooks', { url: 'https://hooks.test/a', events: ['nope'] })).status, 422);
    const h = await c.post('/v1/webhooks', { url: 'https://hooks.test/a', events: ['conversation.created', 'message.created', 'conversation.status_changed'] });
    assert.equal(h.status, 201, JSON.stringify(h.body));
    secret = h.body.signingSecret;
    assert.match(secret, /^whsec_/);
    assert.equal((await c.get('/v1/webhooks')).body[0].secret.startsWith('••••'), true);

    convId = await inbound('zoe@example.com', '<w1@x>');
    const types = received.map((r) => JSON.parse(r.body).type);
    assert.deepEqual(types.sort(), ['conversation.created', 'message.created']);
    const created = received.find((r) => JSON.parse(r.body).type === 'conversation.created')!;
    const expected = `sha256=${createHmac('sha256', secret).update(`${created.headers['x-chathound-timestamp']}.${created.body}`).digest('hex')}`;
    assert.equal(created.headers['x-chathound-signature'], expected);
    assert.equal(JSON.parse(created.body).data.customer.email, 'zoe@example.com');

    received.length = 0;
    await c.patch(`/v1/conversations/${convId}`, { status: 'resolved' });
    await drain(app);
    const ev = received.map((r) => JSON.parse(r.body));
    assert.equal(ev[0].type, 'conversation.status_changed');
    assert.deepEqual([ev[0].data.from, ev[0].data.to], ['open', 'resolved']);
  });

  it('notes are not sent to webhooks; 4xx is not retried', async () => {
    received.length = 0;
    await c.post(`/v1/conversations/${convId}/notes`, { text: 'internal only' });
    await drain(app);
    assert.equal(received.length, 0);
    hookStatus = 410;
    await inbound('zoe@example.com', '<w2@x>');
    hookStatus = 200;
    const jobs = await c.get('/v1/jobs?type=webhook.deliver&status=failed');
    assert.ok(jobs.body.data.length >= 1);
    assert.equal(jobs.body.data[0].attempts, 1);
  });

  it('mentions folder lists conversations where I was mentioned', async () => {
    const me = (await c.get('/v1/auth/me')).body;
    const other = await inbound('yan@example.com', '<w3@x>');
    assert.equal((await c.get('/v1/conversations?mentioned=me')).body.total, 0);
    await c.post(`/v1/conversations/${other}/notes`, { text: '@Admin please look', mentions: [me.id] });
    const list = await c.get('/v1/conversations?mentioned=me');
    assert.equal(list.body.total, 1);
    assert.equal(list.body.data[0].id, other);
    assert.equal((await c.get('/v1/conversations/counts')).body.mentions, 1);
  });

  it('widget: background polling does not mark replies as read', async () => {
    const w = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'widget', name: 'Chat' })).body;
    const v = new Client(base);
    const token = (await v.post(`/v1/widget/${w.publicKey}/session`, {})).body.visitorToken;
    const h = { 'x-visitor-token': token };
    const sent = await v.req('POST', `/v1/widget/${w.publicKey}/messages`, { text: 'hello' }, h);
    const id = sent.body.conversationId;
    await drain(app);
    const { DATABASE } = await import('../src/db/database.js');
    const db = app.get(DATABASE);
    const seenAt = async () => (await db.selectFrom('conversations').select('customer_last_seen_at').where('id', '=', id).executeTakeFirstOrThrow()).customer_last_seen_at;
    const before = await seenAt();
    await new Promise((r) => setTimeout(r, 20));
    await v.req('GET', `/v1/widget/${w.publicKey}/messages?seen=0`, undefined, h);
    assert.equal((await seenAt())?.getTime(), before?.getTime());
    assert.equal((await v.req('POST', `/v1/widget/${w.publicKey}/seen`, {}, h)).status, 204);
    assert.ok((await seenAt())!.getTime() > before!.getTime());
  });
});
