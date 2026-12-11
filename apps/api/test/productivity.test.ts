import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('auto-assignment, availability, bulk actions, maintenance', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  let seq = 0;
  const agents: Record<string, { id: string; client: Client }> = {};

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    // The admin is away: only the two agents below take new conversations.
    await c.patch('/v1/auth/me', { availability: 'away' });
    const agentRole = (await c.get('/v1/roles')).body.find((r: any) => r.code === 'agent').id;
    const readonly = (await c.get('/v1/roles')).body.find((r: any) => r.code === 'readonly').id;
    for (const name of ['ana', 'ben']) {
      const u = (await c.post('/v1/users', { username: name, displayName: name.toUpperCase(), password: 'Quarry8812z', roleIds: [agentRole] })).body;
      const client = new Client(base);
      await client.login(name, 'Quarry8812z');
      agents[name] = { id: u.id, client };
    }
    await c.post('/v1/users', { username: 'viewer', displayName: 'Viewer', password: 'Quarry8812z', roleIds: [readonly] }); // cannot reply: never assigned
    storeId = (await c.post('/v1/stores', { name: 'Team Store' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@team.test' } })).body;
    const store = (await c.get(`/v1/stores/${storeId}`)).body;
    await c.patch(`/v1/stores/${storeId}`, { autoReply: { ...store.autoReply, autoAssign: { enabled: true } } });
  });
  after(async () => {
    await app?.close();
  });

  const mail = async (from: string, text = 'Hello') => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from, to: 'help@team.test', subject: `Q${++seq}`, text, messageId: `<p${seq}@x>` }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    return r.body.conversationId as string;
  };
  const assignee = async (id: string) => (await c.get(`/v1/conversations/${id}`)).body.assignee?.id ?? null;

  it('spreads new conversations over online agents who can reply', async () => {
    const ids = [await mail('a@x.com'), await mail('b@x.com'), await mail('c@x.com'), await mail('d@x.com')];
    const who = await Promise.all(ids.map(assignee));
    const count = (id: string) => who.filter((w) => w === id).length;
    assert.equal(count(agents.ana!.id), 2);
    assert.equal(count(agents.ben!.id), 2);
    const msgs = (await c.get(`/v1/conversations/${ids[0]}/messages`)).body;
    assert.ok(msgs.some((m: any) => m.kind === 'event' && /Auto-assigned to/.test(m.text)));
  });

  it('away agents get nothing; rules that assign win', async () => {
    await agents.ben!.client.patch('/v1/auth/me', { availability: 'away' });
    assert.equal((await agents.ben!.client.get('/v1/auth/me')).body.availability, 'away');
    assert.equal(await assignee(await mail('e@x.com')), agents.ana!.id);
    await c.post('/v1/automation-rules', { storeId, name: 'VIP to Ben', conditions: { keywords: ['vip'] }, actions: { assignTo: agents.ben!.id } });
    assert.equal(await assignee(await mail('f@x.com', 'I am a VIP')), agents.ben!.id);
    const dir = (await c.get('/v1/users/directory')).body;
    assert.equal(dir.find((u: any) => u.id === agents.ben!.id).availability, 'away');
  });

  it('bulk: resolve, reassign and tag many at once; permission required', async () => {
    const list = (await c.get(`/v1/conversations?storeId=${storeId}&assignee=${agents.ana!.id}`)).body.data.map((x: any) => x.id);
    assert.ok(list.length >= 2);
    assert.equal((await agents.ana!.client.post('/v1/conversations/bulk', { ids: list, status: 'resolved' })).status, 200, 'agents have inbox.manage');
    const viewer = new Client(base);
    await viewer.login('viewer', 'Quarry8812z');
    assert.equal((await viewer.post('/v1/conversations/bulk', { ids: list, status: 'open' })).status, 403);
    const r = await c.post('/v1/conversations/bulk', { ids: [...list, 'nope'], assigneeId: agents.ben!.id, addTags: ['handover'], priority: 'high' });
    assert.equal(r.body.updated, list.length);
    assert.equal(r.body.failed, 1);
    const one = (await c.get(`/v1/conversations/${list[0]}`)).body;
    assert.equal(one.assignee.id, agents.ben!.id);
    assert.ok(one.tags.includes('handover'));
    assert.equal(one.status, 'resolved');
  });

  it('maintenance removes old jobs, expired sessions and orphan uploads, nothing else', async () => {
    const { MaintenanceService } = await import('../src/maintenance/maintenance.service.js');
    const { DATABASE } = await import('../src/db/database.js');
    const db = app.get(DATABASE);
    const old = new Date(Date.now() - 40 * 86400_000);
    await db.updateTable('jobs').set({ finished_at: old }).where('status', '=', 'succeeded').execute();
    const form = new FormData();
    form.append('file', new Blob(['%PDF-1.4'], { type: 'application/pdf' }), 'x.pdf');
    const up = (await c.post(`/v1/attachments?storeId=${storeId}`, form)).body;
    await db.updateTable('attachments').set({ created_at: old }).where('id', '=', up.id).execute();
    const before = (await db.selectFrom('messages').select((eb: any) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n;
    const r = await app.get(MaintenanceService).run();
    assert.ok(r.jobs > 0);
    assert.equal(r.attachments, 1);
    assert.equal((await c.get(`/v1/attachments/${up.id}`)).status, 404);
    const after = (await db.selectFrom('messages').select((eb: any) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n;
    assert.equal(Number(after), Number(before));
    assert.equal((await c.get('/v1/auth/me')).status, 200, 'live sessions kept');
  });
});
