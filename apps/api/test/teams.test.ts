import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('teams', () => {
  let app: INestApplication;
  let base: string;
  let admin: Client;
  let ana: Client;
  let bob: Client;
  let anaId: string;
  let bobId: string;
  let storeId: string;
  let email: any;
  let team: any;
  let seq = 0;
  const mail = async (subject: string) => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: `c${++seq}@example.com`, to: 'help@t.test', subject, text: subject, messageId: `<tm${seq}@x>` }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    return r.body.conversationId as string;
  };

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    admin = new Client(base);
    await admin.login('admin', 'Kestrel7413');
    await admin.patch('/v1/auth/me', { availability: 'away' });
    storeId = (await admin.post('/v1/stores', { name: 'Team Store' })).body.id;
    email = (await admin.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@t.test' } })).body;
    const agentRole = (await admin.get('/v1/roles')).body.find((r: any) => r.code === 'agent').id;
    for (const [u, set] of [
      ['ana', (id: string, c: Client) => ((anaId = id), (ana = c))],
      ['bob', (id: string, c: Client) => ((bobId = id), (bob = c))],
    ] as const) {
      const id = (await admin.post('/v1/users', { username: u, displayName: u.toUpperCase(), password: 'Orchard5531p', roleIds: [agentRole] })).body.id;
      const c = new Client(base);
      await c.login(u, 'Orchard5531p');
      set(id, c);
    }
    await ana.patch('/v1/auth/me', { availability: 'online' });
    await bob.patch('/v1/auth/me', { availability: 'online' });
  });
  after(async () => {
    await app?.close();
  });

  it('admins manage teams; agents see them', async () => {
    assert.equal((await ana.post('/v1/teams', { name: 'Nope' })).status, 403);
    const r = await admin.post('/v1/teams', { name: 'Returns desk', description: 'Returns and exchanges', memberIds: [anaId] });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    team = r.body;
    assert.equal((await admin.post('/v1/teams', { name: 'Returns desk' })).status, 409);
    const list = (await ana.get('/v1/teams')).body;
    assert.deepEqual(list.map((t: any) => [t.name, t.members.map((m: any) => m.name), t.autoAssign]), [['Returns desk', ['ANA'], true]]);
  });

  it('handing a conversation to a team assigns an online member; folders by team', async () => {
    const id = await mail('Broken zipper');
    const r = await bob.patch(`/v1/conversations/${id}`, { teamId: team.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const conv = (await admin.get(`/v1/conversations/${id}`)).body;
    assert.deepEqual(conv.team, { id: team.id, name: 'Returns desk' });
    assert.equal(conv.assignee?.id, anaId, 'only team members are candidates');
    const events = (await admin.get(`/v1/conversations/${id}/messages`)).body.filter((m: any) => m.kind === 'event').map((m: any) => m.text);
    assert.ok(events.some((t: string) => /moved to team Returns desk/.test(t)));
    assert.ok(events.some((t: string) => /Auto-assigned to ANA \(team Returns desk\)/.test(t)));

    assert.deepEqual((await ana.get('/v1/conversations?teamId=mine')).body.data.map((c: any) => c.id), [id]);
    assert.equal((await bob.get('/v1/conversations?teamId=mine')).body.total, 0);
    assert.equal((await admin.get(`/v1/conversations?teamId=${team.id}`)).body.data[0].team.name, 'Returns desk');
    assert.equal((await admin.get('/v1/conversations?teamId=none')).body.total, 0);
    assert.equal((await admin.patch(`/v1/conversations/${id}`, { teamId: 'NOPE' })).status, 422);
  });

  it('a rule hands new conversations to a team, which assigns even with store auto-assign off', async () => {
    const rule = await admin.post('/v1/automation-rules', { storeId, name: 'Returns', conditions: { keywords: ['return'] }, actions: { assignTeam: team.id } });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));
    assert.equal((await admin.post('/v1/automation-rules', { storeId, name: 'Bad', conditions: {}, actions: { assignTeam: 'NOPE' } })).status, 422);
    const id = await mail('I want to return my boots');
    const conv = (await admin.get(`/v1/conversations/${id}`)).body;
    assert.equal(conv.team?.id, team.id);
    assert.equal(conv.assignee?.id, anaId);
    const other = await mail('Hello there');
    assert.equal((await admin.get(`/v1/conversations/${other}`)).body.team, null);
  });

  it('bulk team change, team report, deleting a team keeps its conversations', async () => {
    const id = await mail('Another one');
    const b = await admin.post('/v1/conversations/bulk', { ids: [id], teamId: team.id });
    assert.equal(b.body.updated, 1);
    assert.equal((await admin.get('/v1/teams')).body[0].openConversations, 3);
    const rep = (await admin.get(`/v1/reports/team?teamId=${team.id}`)).body;
    assert.equal(rep.conversations.created, 3);
    const all = (await admin.get('/v1/reports/team')).body;
    assert.deepEqual(all.conversations.byTeam.find((t: any) => t.teamId === team.id)?.created, 3);
    await admin.patch(`/v1/teams/${team.id}`, { memberIds: [anaId, bobId], autoAssign: false });
    assert.deepEqual((await admin.get('/v1/teams')).body[0].members.map((m: any) => m.name), ['ANA', 'BOB']);
    assert.equal((await admin.req('DELETE', `/v1/teams/${team.id}`)).status, 204);
    assert.equal((await admin.get(`/v1/conversations/${id}`)).body.team, null);
    assert.equal((await admin.get('/v1/teams')).body.length, 0);
  });

  it('saved views: personal and shared, live counts, validated filters; new list filters', async () => {
    const id = await mail('Urgent: wrong size');
    await admin.patch(`/v1/conversations/${id}`, { priority: 'urgent' });
    assert.deepEqual((await ana.get('/v1/conversations?priority=urgent')).body.data.map((c: any) => c.id), [id]);
    assert.equal((await ana.get('/v1/conversations?slaOverdue=true')).status, 200);
    assert.equal((await ana.get('/v1/conversations?priority=whenever')).status, 422);

    assert.equal((await ana.post('/v1/views', { name: 'Bad', filters: { colour: 'red' } })).status, 422);
    assert.equal((await ana.post('/v1/views', { name: 'Shared', filters: {}, shared: true })).status, 403, 'agents cannot share');
    const mine = await ana.post('/v1/views', { name: 'Urgent open', filters: { status: 'open', priority: 'urgent' } });
    assert.equal(mine.status, 201, JSON.stringify(mine.body));
    assert.equal(mine.body.count, 1);
    const shared = await admin.post('/v1/views', { name: 'Everything open', filters: { status: 'open' }, shared: true });
    assert.equal(shared.status, 201);

    const anaViews = (await ana.get('/v1/views')).body;
    assert.deepEqual(anaViews.map((v: any) => [v.name, v.mine, v.shared]).sort(), [['Everything open', false, true], ['Urgent open', true, false]]);
    assert.ok(anaViews.find((v: any) => v.shared).count >= 1);
    assert.deepEqual((await bob.get('/v1/views')).body.map((v: any) => v.name), ['Everything open'], "others' personal views stay private");
    assert.equal((await bob.req('DELETE', `/v1/views/${mine.body.id}`)).status, 404);
    assert.equal((await ana.req('DELETE', `/v1/views/${shared.body.id}`)).status, 403);
    const renamed = await ana.patch(`/v1/views/${mine.body.id}`, { name: 'Urgent', filters: { priority: 'urgent', status: 'all' } });
    assert.equal(renamed.body.name, 'Urgent');
    assert.equal((await ana.req('DELETE', `/v1/views/${mine.body.id}`)).status, 204);
  });

  it('notification center: assignment, folded customer replies, mentions, read state', async () => {
    const inbound = (subject: string, text: string, messageId: string, inReplyTo?: string) =>
      new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'nora@example.com', to: 'help@t.test', subject, text, messageId, inReplyTo }), {
        'content-type': 'message/rfc822',
        authorization: `Bearer ${email.inboundSecret}`,
      });
    const settle = async () => {
      await drain(app);
      await new Promise((r) => setTimeout(r, 150));
    };
    const r = await inbound('Parcel', 'Where is my parcel?', '<nora1@x>');
    await settle();
    const id = r.body.conversationId;
    await ana.post('/v1/notifications/read-all', {});
    await admin.patch(`/v1/conversations/${id}`, { assigneeId: anaId });
    await settle();
    let n = (await ana.get('/v1/notifications')).body;
    assert.equal(n.unread, 1);
    assert.deepEqual([n.data[0].kind, n.data[0].actorName, n.data[0].conversationId], ['assign', 'Admin', id]);
    assert.match(n.data[0].text, /nora@example.com · Parcel/);

    await inbound('Re: Parcel', 'Any news?', '<nora2@x>', '<nora1@x>');
    await settle();
    await inbound('Re: Parcel', 'Hello??', '<nora3@x>', '<nora2@x>');
    await settle();
    n = (await ana.get('/v1/notifications?unread=true')).body;
    const replies = n.data.filter((x: any) => x.kind === 'reply');
    assert.equal(replies.length, 1, 'customer replies fold into one unread notification');
    assert.match(replies[0].text, /Hello\?\?/);

    await admin.post(`/v1/conversations/${id}/notes`, { text: '@ANA can you check?', mentions: [anaId] });
    await settle();
    assert.equal((await ana.get('/v1/notifications/unread-count')).body.unread, 3);
    assert.equal((await bob.get('/v1/notifications')).body.data.some((x: any) => x.conversationId === id), false);
    assert.equal((await bob.post(`/v1/notifications/${replies[0].id}/read`)).status, 404, "others' notifications are not found");

    assert.equal((await ana.post(`/v1/notifications/${replies[0].id}/read`)).body.unread, 2);
    assert.equal((await ana.post('/v1/notifications/read-all', { conversationId: id })).body.unread, 0);
    const tok = await admin.post('/v1/tokens', { name: 'n', permissions: ['inbox.read'] });
    assert.equal((await new Client(base, tok.body.token).get('/v1/notifications')).status, 403);
  });

  it('global search for the command palette', async () => {
    const id = await mail('Zebra-striped scarf question');
    await admin.post('/v1/kb/articles', { storeId, title: 'Zebra scarf care', body: 'Hand wash cold.' });
    const r = await ana.get('/v1/search?q=Zebra');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.conversations.data.some((c: any) => c.id === id));
    assert.deepEqual(r.body.articles.data.map((a: any) => a.title), ['Zebra scarf care']);
    assert.ok(Array.isArray(r.body.customers.data));
    assert.equal((await ana.get('/v1/search')).status, 422);
  });

  it('onboarding checklist reflects setup', async () => {
    const r = await admin.get(`/v1/onboarding?storeId=${storeId}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const done = Object.fromEntries(r.body.steps.map((s: any) => [s.key, s.done]));
    assert.equal(done.store, true);
    assert.equal(done.channel, true);
    assert.equal(done.agents, true);
    assert.equal(done.conversation, true);
    assert.equal(r.body.total, 8);
    assert.equal((await ana.get(`/v1/onboarding?storeId=${storeId}`)).status, 403);
  });

  it('search: operators in the query are safe, emails and Chinese text are found', async () => {
    const id = await mail('Order help');
    const { booleanQuery } = await import('../src/conversations/conversations.service.js');
    assert.equal(booleanQuery('a@b.com "x" -y'), '+com*');
    assert.equal(booleanQuery('ab'), '');
    assert.equal(booleanQuery('c12@example.com'), '+c12* +example* +com*');
    const conv = (await admin.get(`/v1/conversations/${id}`)).body;
    const r = await admin.get(`/v1/conversations?q=${encodeURIComponent(conv.customer.email)}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.data.some((c: any) => c.id === id));
    await admin.post(`/v1/conversations/${id}/notes`, { text: '顾客想要退货并换一个尺码' });
    const zh = await admin.get(`/v1/conversations?q=${encodeURIComponent('退货')}`);
    assert.ok(zh.body.data.some((c: any) => c.id === id), 'Chinese words inside a sentence match');
    for (const bad of ['+', '"', '(', '@@', '*a']) assert.equal((await admin.get(`/v1/conversations?q=${encodeURIComponent(bad)}`)).status, 200, bad);
  });
});
