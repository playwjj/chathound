import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6300010000050001', 'hex');

describe('widget files, order-number search, top tags, CSV exports', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let widget: any;

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Files Store' })).body.id;
    widget = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'widget', name: 'Chat' })).body;
  });
  after(async () => {
    await app?.close();
  });

  const visitor = async () => {
    const v = new Client(base);
    const token = (await v.post(`/v1/widget/${widget.publicKey}/session`, {})).body.visitorToken;
    return { v, token, h: { 'x-visitor-token': token } };
  };
  const upload = (v: Client, h: Record<string, string>, name: string, type: string, body: Buffer) => {
    const form = new FormData();
    form.append('file', new Blob([body], { type }), name);
    return v.req('POST', `/v1/widget/${widget.publicKey}/attachments`, form, h);
  };

  it('visitors send photos; only their own uploads; only their own files to download', async () => {
    const a = await visitor();
    const b = await visitor();
    assert.equal((await upload(a.v, a.h, 'evil.html', 'text/html', Buffer.from('<script>'))).status, 422);
    const up = await upload(a.v, a.h, 'broken-heel.png', 'image/png', PNG);
    assert.equal(up.status, 201, JSON.stringify(up.body));
    // Another visitor cannot send someone else's upload.
    const steal = await b.v.req('POST', `/v1/widget/${widget.publicKey}/messages`, { text: 'mine', attachmentIds: [up.body.id] }, b.h);
    assert.equal(steal.status, 422);
    const sent = await a.v.req('POST', `/v1/widget/${widget.publicKey}/messages`, { text: '', attachmentIds: [up.body.id] }, a.h);
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    await drain(app);

    const thread = (await a.v.req('GET', `/v1/widget/${widget.publicKey}/messages`, undefined, a.h)).body;
    assert.deepEqual(thread.messages[0].attachments, [{ id: up.body.id, filename: 'broken-heel.png', contentType: 'image/png' }]);
    const own = await new Client(base).req('GET', `/v1/widget/${widget.publicKey}/attachments/${up.body.id}?token=${a.token}`);
    assert.equal(own.status, 200);
    assert.equal(own.headers['content-type'], 'image/png');
    assert.match(own.headers['content-security-policy'], /sandbox/);
    assert.equal((await new Client(base).req('GET', `/v1/widget/${widget.publicKey}/attachments/${up.body.id}?token=${b.token}`)).status, 404);

    // The agent sees it, and a PDF the agent sends is downloadable by the visitor (as a file, not inline).
    const conv = (await c.get(`/v1/conversations/${sent.body.conversationId}/messages`)).body;
    assert.equal(conv[0].attachments[0].filename, 'broken-heel.png');
    const form = new FormData();
    form.append('file', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'return-label.pdf');
    const agentFile = (await c.post(`/v1/attachments?storeId=${storeId}`, form)).body;
    await c.post(`/v1/conversations/${sent.body.conversationId}/reply`, { text: 'Here is your return label', attachmentIds: [agentFile.id] });
    await drain(app);
    const t2 = (await a.v.req('GET', `/v1/widget/${widget.publicKey}/messages`, undefined, a.h)).body;
    const pdf = t2.messages.at(-1).attachments[0];
    const dl = await new Client(base).req('GET', `/v1/widget/${widget.publicKey}/attachments/${pdf.id}?token=${a.token}`);
    assert.equal(dl.status, 200);
    assert.match(dl.headers['content-disposition'], /^attachment;/);
  });

  it('finds conversations by order number; lists top tags', async () => {
    const email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@files.test' } })).body;
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'olga@example.com', to: 'help@files.test', subject: 'Hello', text: 'no number here', messageId: '<o1@x>' }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    const conv = (await c.get(`/v1/conversations/${r.body.conversationId}`)).body;
    const { DATABASE } = await import('../src/db/database.js');
    const db = app.get(DATABASE);
    const now = new Date();
    await db.insertInto('commerce_connections').values({ id: 'CONNFILES00000000000000001', store_id: storeId, platform: 'shopify', name: 'x', base_url: 'x.myshopify.com', credentials: 'v1:a:b:c', webhook_key: 'kf', status: 'paused', last_sync_at: null, last_error: null, created_at: now, updated_at: now }).execute();
    await db.insertInto('order_snapshots').values({ id: 'ORDFILES000000000000000001', store_id: storeId, connection_id: 'CONNFILES00000000000000001', customer_id: conv.customer.id, external_id: 'e', order_number: '#4711', email: 'olga@example.com', status: 'open', financial_status: null, fulfillment_status: null, currency: 'EUR', total: '9', line_items: '[]', shipping_address: null, tracking: '[]', admin_url: null, placed_at: now, remote_updated_at: null, synced_at: now }).execute();
    for (const q of ['4711', '%234711']) {
      const hits = (await c.get(`/v1/conversations?storeId=${storeId}&q=${q}`)).body.data.map((x: any) => x.id);
      assert.ok(hits.includes(conv.id), `search ${q}`);
    }
    await c.patch(`/v1/conversations/${conv.id}`, { tags: ['returns', 'vip'] });
    const tags = (await c.get(`/v1/conversations/tags?storeId=${storeId}`)).body;
    assert.deepEqual(tags.map((t: any) => t.tag).sort(), ['returns', 'vip']);
  });

  it('exports CSV with a BOM and formula-safe cells', async () => {
    await c.patch('/v1/auth/me', { displayName: '=HYPERLINK("http://evil")' });
    const team = await c.get(`/v1/reports/team.csv?storeId=${storeId}`);
    assert.equal(team.status, 200);
    assert.match(team.headers['content-type'], /text\/csv/);
    assert.ok(String(team.body).startsWith('agent,assigned'));
    const raw = Buffer.from(await (await fetch(`${base}/v1/reports/team.csv`, { headers: { cookie: (c as any).cookie } })).arrayBuffer());
    assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'UTF-8 BOM for Excel');
    assert.match(String(team.body), /"'=HYPERLINK\(""http:\/\/evil""\)"/);
    const runs = await c.get('/v1/reports/ai-runs.csv');
    assert.equal(runs.status, 200);
    assert.match(String(runs.body), /^time,store_id/);
  });
});
