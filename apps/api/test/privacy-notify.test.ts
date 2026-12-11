import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('data export/erasure, agent notifications, widget ratings', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  let OUTBOX: any[];
  let db: any;
  let seq = 0;

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    ({ FAKE_OUTBOX: OUTBOX } = await import('../src/email/email.service.js'));
    const { DATABASE } = await import('../src/db/database.js');
    db = app.get(DATABASE);
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    await c.patch('/v1/auth/me', { email: 'admin@shop.test' });
    storeId = (await c.post('/v1/stores', { name: 'Privacy Store' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@priv.test' } })).body;
  });
  after(async () => {
    await app?.close();
  });

  const mail = async (from: string, text: string, attach = false) => {
    const raw = attach
      ? [`From: ${from}`, 'To: help@priv.test', `Subject: S${++seq}`, `Message-ID: <pv${seq}@x>`, 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b"', '', '--b', 'Content-Type: text/plain', '', text, '--b', 'Content-Type: application/pdf', 'Content-Disposition: attachment; filename="id.pdf"', 'Content-Transfer-Encoding: base64', '', Buffer.from('%PDF').toString('base64'), '--b--', ''].join('\r\n')
      : rawEmail({ from, to: 'help@priv.test', subject: `S${++seq}`, text, messageId: `<pv${seq}@x>` });
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, raw, { 'content-type': 'message/rfc822', authorization: `Bearer ${email.inboundSecret}` });
    await drain(app);
    return r.body.conversationId as string;
  };

  it('exports and erases one customer completely, leaving others alone', async () => {
    const conv = await mail('Paula <paula@example.com>', 'My address is 1 Secret Lane', true);
    const other = await mail('otto@example.com', 'unrelated');
    await c.post(`/v1/conversations/${conv}/reply`, { text: 'Thanks Paula' });
    await c.post(`/v1/conversations/${conv}/notes`, { text: 'internal' });
    const custId = (await c.get(`/v1/conversations/${conv}`)).body.customer.id;
    await c.patch(`/v1/customers/${custId}`, { note: 'VIP, lives at 1 Secret Lane' });
    const now = new Date();
    await db.insertInto('commerce_connections').values({ id: 'CONN0000000000000000000001', store_id: storeId, platform: 'shopify', name: 'x', base_url: 'x.myshopify.com', credentials: 'v1:a:b:c', webhook_key: 'k1', status: 'paused', last_sync_at: null, last_error: null, created_at: now, updated_at: now }).execute();
    await db.insertInto('order_snapshots').values({ id: 'ORD0000000000000000000001X', store_id: storeId, connection_id: 'CONN0000000000000000000001', customer_id: null, external_id: 'e1', order_number: '#1', email: 'paula@example.com', status: 'open', financial_status: null, fulfillment_status: null, currency: 'USD', total: '5', line_items: '[]', shipping_address: '{"address1":"1 Secret Lane"}', tracking: '[]', admin_url: null, placed_at: now, remote_updated_at: null, synced_at: now }).execute();

    const ex = await c.get(`/v1/customers/${custId}/export`);
    assert.equal(ex.status, 200);
    assert.match(ex.headers['content-disposition'], /attachment/);
    assert.equal(ex.body.customer.email, 'paula@example.com');
    assert.equal(ex.body.conversations[0].messages.length, 2, 'notes are not exported');
    assert.equal(ex.body.conversations[0].messages[0].attachments[0].filename, 'id.pdf');
    assert.equal(ex.body.orders[0].number, '#1');

    const fileKey = (await db.selectFrom('attachments').select('file_key').executeTakeFirstOrThrow()).file_key;
    const { FileStore } = await import('../src/common/files.js');
    const filePath = app.get(FileStore).path(fileKey);
    assert.ok(existsSync(filePath));

    assert.equal((await c.post(`/v1/customers/${custId}/erase`, { confirm: 'wrong' })).status, 422);
    const r = await c.post(`/v1/customers/${custId}/erase`, { confirm: 'PAULA@example.com' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body, { conversations: 1, messages: 3, attachments: 1, orders: 1, aiRuns: 0 });
    assert.equal((await c.get(`/v1/customers/${custId}`)).status, 404);
    assert.equal((await c.get(`/v1/conversations/${conv}`)).status, 404);
    assert.equal(existsSync(filePath), false, 'attachment file removed');
    assert.equal((await db.selectFrom('order_snapshots').selectAll().execute()).length, 0);
    const audit = await db.selectFrom('audit_logs').select(['action', 'changes']).where('entity_id', '=', custId).execute();
    assert.ok(audit.every((a: any) => !String(a.changes ?? '').includes('Secret Lane')));
    assert.ok(audit.some((a: any) => a.action === 'customer.erased'));
    assert.equal((await c.get(`/v1/conversations/${other}`)).status, 200);
  });

  it('emails agents on @mention and on assignment, respecting preferences', async () => {
    const role = (await c.get('/v1/roles')).body.find((x: any) => x.code === 'agent').id;
    const zoe = (await c.post('/v1/users', { username: 'zoe', displayName: 'Zoe', email: 'zoe@shop.test', password: 'Meadow4417k', roleIds: [role] })).body;
    const conv = await mail('kai@example.com', 'help');
    OUTBOX.length = 0;
    await c.post(`/v1/conversations/${conv}/notes`, { text: '@Zoe can you take this?', mentions: [zoe.id] });
    await c.patch(`/v1/conversations/${conv}`, { assigneeId: zoe.id });
    await drain(app);
    const toZoe = OUTBOX.filter((m) => m.to === 'zoe@shop.test');
    assert.equal(toZoe.length, 2);
    assert.match(toZoe.map((m) => m.subject).join('|'), /Admin mentioned you in #\d+/);
    assert.match(toZoe.map((m) => m.subject).join('|'), /was assigned to you/);
    assert.match(toZoe[0].text, /http:\/\/help\.test\/inbox\//);

    // Self-assignment and switched-off preferences send nothing.
    OUTBOX.length = 0;
    const zc = new Client(base);
    await zc.login('zoe', 'Meadow4417k');
    await zc.patch('/v1/auth/me', { emailOnMention: false });
    const conv2 = await mail('lia@example.com', 'hi');
    await zc.patch(`/v1/conversations/${conv2}`, { assigneeId: zoe.id });
    await c.post(`/v1/conversations/${conv2}/notes`, { text: 'fyi', mentions: [zoe.id] });
    await drain(app);
    assert.equal(OUTBOX.filter((m) => m.to === 'zoe@shop.test').length, 0);
  });

  it('widget visitors rate resolved chats inside the widget', async () => {
    const store = (await c.get(`/v1/stores/${storeId}`)).body;
    await c.patch(`/v1/stores/${storeId}`, { autoReply: { ...store.autoReply, csat: { enabled: true, delayMinutes: 0, text: 'Rate us' } } });
    const w = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'widget', name: 'Chat' })).body;
    const v = new Client(base);
    const token = (await v.post(`/v1/widget/${w.publicKey}/session`, {})).body.visitorToken;
    const h = { 'x-visitor-token': token };
    const sent = await v.req('POST', `/v1/widget/${w.publicKey}/messages`, { text: 'Do you ship to Norway?' }, h);
    await drain(app);
    assert.deepEqual((await v.req('GET', `/v1/widget/${w.publicKey}/messages`, undefined, h)).body.rating, { asked: false, rating: null });
    await c.post(`/v1/conversations/${sent.body.conversationId}/reply`, { text: 'Yes we do!', status: 'resolved' });
    await drain(app);
    const after = (await v.req('GET', `/v1/widget/${w.publicKey}/messages`, undefined, h)).body;
    assert.equal(after.status, 'resolved', 'the resolved thread stays visible');
    assert.equal(after.messages.length, 2);
    assert.deepEqual(after.rating, { asked: true, rating: null });
    assert.equal((await v.req('POST', `/v1/widget/${w.publicKey}/rate`, { rating: 9 }, h)).status, 422);
    assert.equal((await v.req('POST', `/v1/widget/${w.publicKey}/rate`, { rating: 4, comment: 'quick' }, h)).status, 200);
    assert.deepEqual((await v.req('GET', `/v1/widget/${w.publicKey}/messages`, undefined, h)).body.rating, { asked: true, rating: 4 });
    const team = (await c.get(`/v1/reports/team?storeId=${storeId}`)).body;
    assert.equal(team.csat.responses, 1);
    // Writing again starts a new conversation.
    const again = await v.req('POST', `/v1/widget/${w.publicKey}/messages`, { text: 'One more thing' }, h);
    assert.notEqual(again.body.conversationId, sent.body.conversationId);
  });
});
