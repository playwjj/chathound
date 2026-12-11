import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('store-level access', () => {
  let app: INestApplication;
  let base: string;
  let admin: Client;
  let agent: Client;
  let agentId: string;
  const S: Record<'a' | 'b', { id: string; email: any; conv: string; customer: string; article: string }> = {} as never;
  let seq = 0;

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    admin = new Client(base);
    await admin.login('admin', 'Kestrel7413');
    for (const k of ['a', 'b'] as const) {
      const id = (await admin.post('/v1/stores', { name: `Store ${k.toUpperCase()}` })).body.id;
      const email = (await admin.post(`/v1/stores/${id}/channels`, { kind: 'email', name: 'Mail', settings: { address: `help@${k}.test` } })).body;
      const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: `cust-${k}@example.com`, to: `help@${k}.test`, subject: `Hello ${k}`, text: `secret of ${k}`, messageId: `<sa${++seq}@x>` }), {
        'content-type': 'message/rfc822',
        authorization: `Bearer ${email.inboundSecret}`,
      });
      await drain(app);
      const conv = (await admin.get(`/v1/conversations/${r.body.conversationId}`)).body;
      const article = (await admin.post('/v1/kb/articles', { storeId: id, title: `Policy ${k}`, body: `Rules of store ${k}` })).body.id;
      S[k] = { id, email, conv: conv.id, customer: conv.customer.id, article };
    }
    const roles = (await admin.get('/v1/roles')).body;
    const agentRole = roles.find((r: any) => r.code === 'agent').id;
    const readonlyRole = roles.find((r: any) => r.code === 'readonly').id;
    const u = await admin.post('/v1/users', { username: 'ana', displayName: 'Ana', password: 'Orchard5531p', roleIds: [agentRole, readonlyRole], storeIds: [S.a.id] });
    assert.equal(u.status, 201, JSON.stringify(u.body));
    assert.deepEqual(u.body.storeIds, [S.a.id]);
    agentId = u.body.id;
    agent = new Client(base);
    await agent.login('ana', 'Orchard5531p');
  });
  after(async () => {
    await app?.close();
  });

  it('sees only its stores, conversations, customers and knowledge', async () => {
    assert.deepEqual((await agent.get('/v1/stores')).body.map((s: any) => s.id), [S.a.id]);
    assert.equal((await agent.get(`/v1/stores/${S.b.id}`)).status, 404);
    const convs = (await agent.get('/v1/conversations')).body.data.map((c: any) => c.id);
    assert.deepEqual(convs, [S.a.conv]);
    assert.equal((await agent.get(`/v1/conversations?storeId=${S.b.id}`)).status, 404);
    assert.equal((await agent.get('/v1/conversations?q=secret')).body.total, 1);
    assert.equal((await agent.get('/v1/conversations/counts')).body.byStatus.open, 1);
    assert.deepEqual((await agent.get('/v1/customers')).body.data.map((c: any) => c.id), [S.a.customer]);
    assert.deepEqual((await agent.get('/v1/kb/articles')).body.data.map((a: any) => a.id), [S.a.article]);
  });

  it('cannot read or change anything of another store (404, not 403)', async () => {
    const b = S.b;
    for (const [m, path, body] of [
      ['GET', `/v1/conversations/${b.conv}`],
      ['GET', `/v1/conversations/${b.conv}/messages`],
      ['POST', `/v1/conversations/${b.conv}/reply`, { text: 'hi' }],
      ['POST', `/v1/conversations/${b.conv}/notes`, { text: 'hi' }],
      ['PATCH', `/v1/conversations/${b.conv}`, { status: 'resolved' }],
      ['GET', `/v1/customers/${b.customer}`],
      ['PATCH', `/v1/customers/${b.customer}`, { note: 'x' }],
      ['GET', `/v1/kb/articles/${b.article}`],
      ['PATCH', `/v1/kb/articles/${b.article}`, { title: 'x' }],
      ['GET', `/v1/kb/search?storeId=${b.id}&q=rules`],
      ['GET', `/v1/conversations/${b.conv}/csat`],
      ['GET', `/v1/reports/team?storeId=${b.id}`],
    ] as Array<[string, string, unknown?]>) {
      const r = await agent.req(m, path, body);
      assert.equal(r.status, 404, `${m} ${path} -> ${r.status}`);
    }
    const bulk = await agent.post('/v1/conversations/bulk', { ids: [S.a.conv, b.conv], addTags: ['x'] });
    assert.deepEqual([bulk.body.updated, bulk.body.failed], [1, 1]);
    assert.deepEqual((await admin.get(`/v1/conversations/${b.conv}`)).body.tags, [], 'store B untouched');
    // Merging a conversation of B into one of A is refused too.
    assert.equal((await agent.post(`/v1/conversations/${S.a.conv}/merge`, { sourceId: b.conv })).status, 404);
  });

  it('reports and AI runs cover only its stores', async () => {
    const team = (await agent.get('/v1/reports/team')).body;
    assert.equal(team.conversations.created, 1);
    const all = (await admin.get('/v1/reports/team')).body;
    assert.equal(all.conversations.created, 2);
  });

  it('the live event stream carries only its stores', async () => {
    const ctrl = new AbortController();
    const res = await fetch(`${base}/v1/events/stream`, { headers: { cookie: (agent as any).cookie }, signal: ctrl.signal });
    const reader = res.body!.getReader();
    let text = '';
    const pump = (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          text += Buffer.from(value).toString();
        }
      } catch {
        /* aborted */
      }
    })();
    await admin.post(`/v1/conversations/${S.b.conv}/notes`, { text: 'note in B' });
    await admin.post(`/v1/conversations/${S.a.conv}/notes`, { text: 'note in A' });
    await new Promise((r) => setTimeout(r, 300));
    ctrl.abort();
    await pump;
    assert.ok(text.includes(S.a.conv), 'A events arrive');
    assert.ok(!text.includes(S.b.conv), 'B events do not');
  });

  it('API tokens inherit the limit; assignment respects it', async () => {
    const tok = await agent.post('/v1/tokens', { name: 't', permissions: ['inbox.read'] });
    // Agents cannot create tokens without tokens.manage: use the admin to create a token for a limited admin instead.
    assert.equal(tok.status, 403);
    assert.equal((await admin.patch(`/v1/conversations/${S.b.conv}`, { assigneeId: agentId })).status, 422);
    assert.equal((await admin.patch(`/v1/conversations/${S.a.conv}`, { assigneeId: agentId })).status, 200);
    const store = (await admin.get(`/v1/stores/${S.b.id}`)).body;
    await admin.patch(`/v1/stores/${S.b.id}`, { autoReply: { ...store.autoReply, autoAssign: { enabled: true } } });
    await admin.patch('/v1/auth/me', { availability: 'away' });
    const r = await new Client(base).req('POST', `/v1/inbound/email/${S.b.email.publicKey}`, rawEmail({ from: 'new-b@example.com', to: 'help@b.test', subject: 'New', text: 'new', messageId: `<sa${++seq}@x>` }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${S.b.email.inboundSecret}`,
    });
    await drain(app);
    assert.equal((await admin.get(`/v1/conversations/${r.body.conversationId}`)).body.assignee, null, 'the A-only agent is never auto-assigned B');
  });

  it('a limited administrator cannot hand out more than they have', async () => {
    const roles = (await admin.get('/v1/roles')).body;
    const adminRole = roles.find((r: any) => r.code === 'admin').id;
    await admin.post('/v1/users', { username: 'lim', displayName: 'Limited admin', password: 'Orchard5531p', roleIds: [adminRole], storeIds: [S.a.id] });
    const lim = new Client(base);
    await lim.login('lim', 'Orchard5531p');
    const agentRole = roles.find((r: any) => r.code === 'agent').id;
    assert.equal((await lim.post('/v1/users', { username: 'x1', displayName: 'X', password: 'Orchard5531p', roleIds: [agentRole] })).status, 422, 'no unlimited agents');
    assert.equal((await lim.post('/v1/users', { username: 'x2', displayName: 'X', password: 'Orchard5531p', roleIds: [agentRole], storeIds: [S.b.id] })).status, 422, 'no foreign stores');
    assert.equal((await lim.post('/v1/users', { username: 'x3', displayName: 'X', password: 'Orchard5531p', roleIds: [agentRole], storeIds: [S.a.id] })).status, 201);
    const superId = (await admin.get('/v1/auth/me')).body.id;
    assert.equal((await lim.patch(`/v1/users/${superId}`, { password: 'Hijack77aaa' })).status, 404, 'cannot touch an unlimited admin');
    assert.equal((await lim.post('/v1/stores', { name: 'C' })).status, 403);
    // A token made by the limited admin sees only store A.
    const tok = await lim.post('/v1/tokens', { name: 'bot', permissions: ['inbox.read'] });
    assert.equal(tok.status, 201, JSON.stringify(tok.body));
    const bot = new Client(base, tok.body.token);
    assert.deepEqual((await bot.get('/v1/conversations')).body.data.map((c: any) => c.id).includes(S.b.conv), false);
    assert.equal((await bot.get(`/v1/conversations/${S.b.conv}`)).status, 404);
  });
});
