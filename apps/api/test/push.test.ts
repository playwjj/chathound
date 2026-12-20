import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createECDH, randomBytes } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { isPushEndpoint } from '../src/notifications/push.service.js';
import { DATABASE } from '../src/db/database.js';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('push endpoint check', () => {
  it('accepts browser push services only', () => {
    assert.ok(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc'));
    assert.ok(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'));
    assert.ok(isPushEndpoint('https://web.push.apple.com/QG'));
    assert.ok(isPushEndpoint('https://wns2-par02p.notify.windows.com/w/?token=x'));
    for (const bad of ['http://fcm.googleapis.com/x', 'https://127.0.0.1/x', 'https://evil.test/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.test/x', 'https://u:p@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://storage.googleapis.com/bucket/x', 'https://evil.mozilla.com/x', 'https://push.apple.com.evil.test/x', 'nonsense'])
      assert.equal(isPushEndpoint(bad), false, bad);
  });
});

describe('console push', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let me: any;
  const sent: Array<{ url: string; headers: Record<string, string>; body: Uint8Array }> = [];
  let answer = 201;
  const endpoint = 'https://fcm.googleapis.com/fcm/send/device-1';
  const keys = { p256dh: createECDH('prime256v1').generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') };

  before(async () => {
    const http = await import('../src/common/http.js');
    const prev = http.external.fetch;
    http.external.fetch = async (url, init) => {
      if (url.startsWith('https://fcm.googleapis.com/')) {
        sent.push({ url, headers: init.headers as Record<string, string>, body: new Uint8Array(init.body as Buffer) });
        return new Response(null, { status: answer });
      }
      return prev(url, init);
    };
    await resetDatabase();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    me = (await c.get('/v1/auth/me')).body;
    storeId = (await c.post('/v1/stores', { name: 'Push Store' })).body.id;
  });
  after(async () => {
    await app?.close();
  });

  it('keeps one VAPID key pair, stored encrypted', async () => {
    const a = (await c.get('/v1/push')).body;
    const b = (await c.get('/v1/push')).body;
    assert.match(a.publicKey, /^[A-Za-z0-9_-]{80,}$/);
    assert.equal(a.publicKey, b.publicKey);
    assert.equal(a.devices, 0);
    const row = await app.get(DATABASE).selectFrom('app_settings').select('value').where('name', '=', 'vapid_keys').executeTakeFirstOrThrow();
    assert.match(row.value, /^v1:/);
    assert.ok(!row.value.includes(a.publicKey));
  });

  it('subscribes only push service addresses; sends without message text; drops gone devices', async () => {
    assert.equal((await c.post('/v1/push/subscriptions', { endpoint: 'https://127.0.0.1/hook', keys })).status, 422);
    assert.equal((await c.post('/v1/push/subscriptions', { endpoint, keys })).status, 201);
    assert.equal((await c.post('/v1/push/subscriptions', { endpoint, keys })).status, 201, 'resubscribing is idempotent');
    assert.equal((await c.get('/v1/push')).body.devices, 1);

    // Someone else assigns a conversation to me: one push.
    const email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@push.test' } })).body;
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'zed@example.com', to: 'help@push.test', subject: 'Secret order details', text: 'My card ends 4242', messageId: '<push1@x.test>' }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    const role = (await c.get('/v1/roles')).body.find((x: any) => x.code === 'agent').id;
    await c.post('/v1/users', { username: 'pia', displayName: 'Pia', password: 'Harbor-Lantern-93', roleIds: [role] });
    const pia = new Client(base);
    await pia.login('pia', 'Harbor-Lantern-93');
    await pia.patch(`/v1/conversations/${r.body.conversationId}`, { assigneeId: me.id });
    for (let i = 0; i < 20 && !sent.length; i++) await new Promise((res) => setTimeout(res, 50));
    assert.equal(sent.length, 1);
    const p = sent[0]!;
    assert.equal(p.url, endpoint);
    assert.equal(p.headers['Content-Encoding'] ?? p.headers['content-encoding'], 'aes128gcm');
    assert.match(p.headers.Authorization ?? p.headers.authorization ?? '', /^vapid t=/);
    assert.ok(p.body.length > 0);
    assert.ok(!Buffer.from(p.body).toString('latin1').includes('4242'), 'payload is encrypted and has no message text');

    // The browser unsubscribed on its side: 410 removes the row.
    answer = 410;
    await c.patch(`/v1/conversations/${r.body.conversationId}`, { assigneeId: null });
    await pia.patch(`/v1/conversations/${r.body.conversationId}`, { assigneeId: me.id });
    for (let i = 0; i < 20 && (await c.get('/v1/push')).body.devices; i++) await new Promise((res) => setTimeout(res, 50));
    assert.equal((await c.get('/v1/push')).body.devices, 0);
  });

  it('pushes a folded new message again once the previous one is a minute old, never with names', async () => {
    answer = 201;
    sent.length = 0;
    await c.post('/v1/push/subscriptions', { endpoint, keys });
    const email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail 2', settings: { address: 'help2@push.test' } })).body;
    const mail = async (n: number) => {
      const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'yan@example.com', to: 'help2@push.test', subject: 'Folding', text: `Message ${n}`, messageId: `<fold${n}@x.test>`, ...(n > 1 && { inReplyTo: '<fold1@x.test>', references: '<fold1@x.test>' }) }), {
        'content-type': 'message/rfc822',
        authorization: `Bearer ${email.inboundSecret}`,
      });
      await drain(app);
      await new Promise((res) => setTimeout(res, 300));
      return r.body.conversationId as string;
    };
    const conv = await mail(1);
    await c.patch(`/v1/conversations/${conv}`, { assigneeId: me.id });
    await new Promise((res) => setTimeout(res, 200));
    sent.length = 0;
    await mail(2);
    assert.equal(sent.length, 1, 'first new message');
    await mail(3);
    assert.equal(sent.length, 1, 'a burst is folded without another push');
    await app.get(DATABASE).updateTable('notifications').set({ created_at: new Date(Date.now() - 2 * 60_000) }).where('user_id', '=', me.id).where('conversation_id', '=', conv).execute();
    await mail(4);
    assert.equal(sent.length, 2, 'pushed again after a quiet minute');
  });

  it('unsubscribes', async () => {
    answer = 201;
    await c.post('/v1/push/subscriptions', { endpoint, keys });
    assert.equal((await c.req('DELETE', '/v1/push/subscriptions', { endpoint })).status, 200);
    assert.equal((await c.get('/v1/push')).body.devices, 0);
  });
});
