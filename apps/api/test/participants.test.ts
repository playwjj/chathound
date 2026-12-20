import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('conversation participants', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  let ana: { id: string; c: Client };
  let ben: { id: string; c: Client };
  let conv: string;
  let seq = 0;
  const mail = async (text: string, extra: Record<string, string> = {}) => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'kim@example.com', to: 'help@part.test', subject: 'Help', text, messageId: `<pt${++seq}@x.test>`, ...extra }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    return r.body.conversationId as string;
  };
  const agent = async (username: string, storeIds?: string[], code = 'agent') => {
    const role = (await c.get('/v1/roles')).body.find((r: any) => r.code === code).id;
    const u = await c.post('/v1/users', { username, displayName: username, password: 'Harbor-Lantern-93', roleIds: [role], ...(storeIds && { storeIds }) });
    assert.equal(u.status, 201, JSON.stringify(u.body));
    const cl = new Client(base);
    await cl.login(username, 'Harbor-Lantern-93');
    return { id: u.body.id as string, c: cl };
  };
  const notes = async (cl: Client) => (await cl.get('/v1/notifications')).body.data as any[];

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Part Store' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@part.test' } })).body;
    ana = await agent('ana');
    ben = await agent('ben');
    conv = await mail('First message');
  });
  after(async () => {
    await app?.close();
  });

  it('agents follow and unfollow; followers get new-message notifications and a Watching count', async () => {
    const r = await ana.c.post(`/v1/conversations/${conv}/participants`, { userId: 'me' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.deepEqual(r.body.map((p: any) => p.name), ['ana']);
    assert.equal((await ana.c.post(`/v1/conversations/${conv}/participants`, { userId: 'me' })).status, 201, 'following twice is fine');
    await mail('Any news?', { inReplyTo: '<pt1@x.test>', references: '<pt1@x.test>' });
    assert.equal((await notes(ana.c)).filter((n) => n.kind === 'reply').length, 1);
    assert.equal((await notes(ben.c)).length, 0);
    const counts = (await ana.c.get(`/v1/conversations/counts?storeId=${storeId}`)).body;
    assert.equal(counts.watching, 1);
    const list = (await ana.c.get(`/v1/conversations?storeId=${storeId}&participant=me`)).body;
    assert.deepEqual(list.data.map((x: any) => x.id), [conv]);
    assert.equal((await ana.c.del(`/v1/conversations/${conv}/participants/me`)).status, 200);
    assert.equal((await ana.c.get(`/v1/conversations?storeId=${storeId}&participant=me`)).body.total, 0);
  });

  it('@mentioned agents join; read-only users follow themselves only; no access, no joining', async () => {
    const n = await c.post(`/v1/conversations/${conv}/notes`, { text: '@ben can you look?', mentions: [ben.id] });
    assert.equal(n.status, 201, JSON.stringify(n.body));
    await drain(app);
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual((await c.get(`/v1/conversations/${conv}/participants`)).body.map((p: any) => p.name), ['ben']);
    const viewer = await agent('vic', undefined, 'readonly');
    assert.equal((await viewer.c.post(`/v1/conversations/${conv}/participants`, { userId: 'me' })).status, 201);
    assert.equal((await viewer.c.post(`/v1/conversations/${conv}/participants`, { userId: ana.id })).status, 403);
    assert.equal((await viewer.c.del(`/v1/conversations/${conv}/participants/${ben.id}`)).status, 403);
    assert.equal((await ana.c.del(`/v1/conversations/${conv}/participants/${ben.id}`)).status, 200, 'agents manage the inbox');
    const other = (await c.post('/v1/stores', { name: 'Other' })).body.id;
    const outsider = await agent('cid', [other]);
    assert.equal((await ana.c.post(`/v1/conversations/${conv}/participants`, { userId: outsider.id })).status, 422);
    assert.equal((await outsider.c.post(`/v1/conversations/${conv}/participants`, { userId: 'me' })).status, 404);
  });

  it('a deactivated agent does not join by mention; Watching counts what its folder lists', async () => {
    const dee = await agent('dee');
    assert.equal((await c.patch(`/v1/users/${dee.id}`, { isActive: false })).status, 200);
    await c.post(`/v1/conversations/${conv}/notes`, { text: '@dee fyi', mentions: [dee.id] });
    await drain(app);
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!(await c.get(`/v1/conversations/${conv}/participants`)).body.some((p: any) => p.id === dee.id));
    await ana.c.post(`/v1/conversations/${conv}/participants`, { userId: 'me' });
    await c.patch(`/v1/conversations/${conv}`, { status: 'pending' });
    assert.equal((await ana.c.get(`/v1/conversations/counts?storeId=${storeId}`)).body.watching, 0, 'pending is not in the open Watching folder');
  });
});
