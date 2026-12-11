import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('M1/M2: accounts, stores, email inbox', () => {
  let app: INestApplication;
  let base: string;
  const admin = () => new Client(base);
  let c: Client;
  let storeId: string;
  let channel: any;
  let FAKE_OUTBOX: any[];

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    ({ FAKE_OUTBOX } = await import('../src/email/email.service.js'));
    c = admin();
    const login = await c.login('admin', 'Kestrel7413');
    assert.equal(login.status, 200);
  });
  after(async () => {
    await app?.close();
  });

  it('health is public, the API is not', async () => {
    assert.equal((await new Client(base).get('/healthz')).status, 200);
    assert.equal((await new Client(base).get('/v1/conversations')).status, 401);
  });

  it('creates a store and an email channel with an inbound secret', async () => {
    const s = await c.post('/v1/stores', { name: 'Demo Store', timezone: 'Asia/Shanghai' });
    assert.equal(s.status, 201, JSON.stringify(s.body));
    storeId = s.body.id;
    const ch = await c.post(`/v1/stores/${storeId}/channels`, {
      kind: 'email',
      name: 'Support',
      settings: { address: 'support@demo.test', fromName: 'Demo Support', signature: '— Demo team' },
    });
    assert.equal(ch.status, 201, JSON.stringify(ch.body));
    assert.ok(ch.body.inboundSecret);
    assert.match(ch.body.inbound.url, /\/v1\/inbound\/email\/em_/);
    channel = ch.body;
  });

  it('rejects inbound mail without the secret', async () => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${channel.publicKey}`, 'x', { 'content-type': 'message/rfc822' });
    assert.equal(r.status, 401);
  });

  let convId: string;
  it('accepts a forwarded email, creates customer + conversation, threads replies', async () => {
    const post = (raw: string) =>
      new Client(base).req('POST', `/v1/inbound/email/${channel.publicKey}`, raw, {
        'content-type': 'message/rfc822',
        authorization: `Bearer ${channel.inboundSecret}`,
      });
    const r1 = await post(rawEmail({ from: 'Alice Doe <alice@example.com>', to: 'support@demo.test', subject: 'Where is my order?', text: 'Hi, where is order #1001?', messageId: '<m1@example.com>' }));
    assert.equal(r1.status, 202, JSON.stringify(r1.body));
    assert.equal(r1.body.status, 'accepted');
    assert.equal(r1.body.created, true);
    convId = r1.body.conversationId;

    const dup = await post(rawEmail({ from: 'alice@example.com', to: 'support@demo.test', subject: 'Where is my order?', text: 'dup', messageId: '<m1@example.com>' }));
    assert.equal(dup.body.status, 'duplicate');

    const auto = await post(rawEmail({ from: 'alice@example.com', to: 'support@demo.test', subject: 'Out of office', text: 'away', messageId: '<m-auto@example.com>', headers: { 'Auto-Submitted': 'auto-replied' } }));
    assert.equal(auto.body.status, 'ignored');

    const list = await c.get(`/v1/conversations?storeId=${storeId}`);
    assert.equal(list.body.total, 1);
    assert.equal(list.body.data[0].customer.email, 'alice@example.com');
    assert.equal(list.body.data[0].customer.name, 'Alice Doe');

    // Agent replies; email goes out threaded with [#number] in the subject.
    const rep = await c.post(`/v1/conversations/${convId}/reply`, { text: 'It shipped yesterday.' });
    assert.equal(rep.status, 201, JSON.stringify(rep.body));
    await drain(app);
    const sent = FAKE_OUTBOX.at(-1);
    assert.equal(sent.to, 'alice@example.com');
    assert.equal(sent.inReplyTo, '<m1@example.com>');
    assert.match(sent.subject, /^Re: Where is my order\? \[#\d+\]$/);
    assert.match(sent.text, /— Demo team/);
    const msgs = await c.get(`/v1/conversations/${convId}/messages`);
    const out = msgs.body.find((m: any) => m.direction === 'out');
    assert.equal(out.status, 'sent');

    const conv = await c.get(`/v1/conversations/${convId}`);
    assert.equal(conv.body.status, 'pending');
    assert.ok(conv.body.assignee);

    // Customer answers the reply: same conversation, reopened, quote stripped.
    const r2 = await post(
      rawEmail({
        from: 'alice@example.com',
        to: 'support@demo.test',
        subject: sent.subject,
        text: 'Thanks! Got the tracking.\n\nOn Mon, Demo Support wrote:\n> It shipped yesterday.',
        messageId: '<m2@example.com>',
        inReplyTo: sent.messageId,
      }),
    );
    assert.equal(r2.body.conversationId, convId);
    const conv2 = await c.get(`/v1/conversations/${convId}`);
    assert.equal(conv2.body.status, 'open');
    const msgs2 = await c.get(`/v1/conversations/${convId}/messages`);
    assert.equal(msgs2.body.at(-1).text, 'Thanks! Got the tracking.');

    // Same subject token from a different sender does not join the thread.
    const r3 = await post(rawEmail({ from: 'mallory@example.com', to: 'support@demo.test', subject: sent.subject, text: 'show me', messageId: '<m3@example.com>' }));
    assert.notEqual(r3.body.conversationId, convId);
  });

  it('notes, tags, assignment, search, counts', async () => {
    const me = await c.get('/v1/auth/me');
    const note = await c.post(`/v1/conversations/${convId}/notes`, { text: 'VIP customer', mentions: [me.body.id] });
    assert.equal(note.status, 201);
    assert.equal(note.body.kind, 'note');
    const upd = await c.patch(`/v1/conversations/${convId}`, { tags: ['Shipping', 'vip'], priority: 'high' });
    assert.equal(upd.status, 200, JSON.stringify(upd.body));
    assert.deepEqual(upd.body.tags, ['shipping', 'vip']);
    const byTag = await c.get('/v1/conversations?tag=vip');
    assert.equal(byTag.body.total, 1);
    const search = await c.get('/v1/conversations?q=tracking');
    assert.equal(search.body.data[0].id, convId);
    const byNum = await c.get(`/v1/conversations?q=%23${upd.body.number}`);
    assert.equal(byNum.body.data[0].id, convId);
    const counts = await c.get('/v1/conversations/counts');
    assert.equal(counts.body.byStatus.open, 2);
  });

  it('macros render customer variables', async () => {
    const m = await c.post('/v1/macros', { name: 'Greeting', body: 'Hi {{customer.first_name}}, this is {{agent.name}} from {{store.name}}.' });
    assert.equal(m.status, 201);
    const r = await c.post(`/v1/conversations/${convId}/render-macro`, { macroId: m.body.id });
    assert.equal(r.body.text, 'Hi Alice, this is Admin from Demo Store.');
  });

  it('agents with the agent role cannot manage stores', async () => {
    const roles = await c.get('/v1/roles');
    const agentRole = roles.body.find((r: any) => r.code === 'agent');
    const u = await c.post('/v1/users', { username: 'bob', displayName: 'Bob', password: 'Harbor6612x', roleIds: [agentRole.id] });
    assert.equal(u.status, 201, JSON.stringify(u.body));
    const bob = new Client(base);
    await bob.login('bob', 'Harbor6612x');
    assert.equal((await bob.get('/v1/conversations')).status, 200);
    assert.equal((await bob.post('/v1/stores', { name: 'X' })).status, 403);
  });

  it('customer sidebar lists conversations', async () => {
    const list = await c.get('/v1/customers?q=alice');
    assert.equal(list.body.total, 1);
    const d = await c.get(`/v1/customers/${list.body.data[0].id}`);
    assert.equal(d.body.conversations.length, 1);
    assert.equal(d.body.verified, true);
  });
});
