import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { startOfDay } from '../src/reports/live.js';
import { DATABASE } from '../src/db/database.js';
import { newId } from '../src/common/ids.js';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('start of day in a time zone', () => {
  it('finds local midnight', () => {
    const now = new Date('2026-12-19T03:00:00Z');
    assert.equal(startOfDay('Asia/Shanghai', now).toISOString(), '2026-12-18T16:00:00.000Z');
    assert.equal(startOfDay('America/New_York', now).toISOString(), '2026-12-18T05:00:00.000Z');
    assert.equal(startOfDay('UTC', now).toISOString(), '2026-12-19T00:00:00.000Z');
    assert.equal(startOfDay('Not/AZone', now).toISOString(), '2026-12-19T00:00:00.000Z');
  });
});

describe('live dashboard', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  let seq = 0;
  const mail = async (from: string, text: string) => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from, to: 'help@live.test', subject: text, text, messageId: `<lv${++seq}@x.test>` }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    return r.body.conversationId as string;
  };

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Live Store' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@live.test' } })).body;
  });
  after(async () => {
    await app?.close();
  });

  it('counts the queue, SLA, agents and today', async () => {
    const me = (await c.get('/v1/auth/me')).body;
    const a = await mail('a@example.com', 'First question');
    const b = await mail('b@example.com', 'Second question');
    const d = await mail('d@example.com', 'Third question');
    // a: answered by the agent; b: assigned to me, waiting; d: unassigned, waiting, SLA due soon.
    assert.equal((await c.post(`/v1/conversations/${a}/reply`, { text: 'Hello!', status: 'resolved' })).status, 201);
    await c.patch(`/v1/conversations/${b}`, { assigneeId: me.id });
    const db = app.get(DATABASE);
    await db.updateTable('conversations').set({ sla_due_at: new Date(Date.now() + 10 * 60_000), sla_breached_at: null }).where('id', '=', d).execute();
    // b: overdue but not stamped by the SLA job yet; a: breached earlier and answered since (stamp stays, nothing due).
    await db.updateTable('conversations').set({ sla_due_at: new Date(Date.now() - 60_000), sla_breached_at: null, needs_human: 1 }).where('id', '=', b).execute();
    await db.updateTable('conversations').set({ sla_due_at: null, sla_breached_at: new Date() }).where('id', '=', a).execute();
    // System messages (survey invitations) are not replies.
    await db
      .insertInto('messages')
      .values({ id: newId(), conversation_id: a, kind: 'message', direction: 'out', sender_type: 'system', sender_id: null, sender_name: null, body_text: 'How did we do?', body_html: null, status: 'sent', error: null, ai_run_id: null, mentions: null, email_message_id: null, email_in_reply_to: null, email_references: null, original_text: null, created_at: new Date(), updated_at: new Date() })
      .execute();
    await db
      .insertInto('messages')
      .values({ id: newId(), conversation_id: d, kind: 'message', direction: 'out', sender_type: 'ai_auto', sender_id: null, sender_name: 'AI', body_text: 'Auto', body_html: null, status: 'sent', error: null, ai_run_id: null, mentions: null, email_message_id: null, email_in_reply_to: null, email_references: null, original_text: null, created_at: new Date(), updated_at: new Date() })
      .execute();
    await db.updateTable('conversations').set({ last_message_at: new Date(Date.now() + 1000) }).where('id', '=', d).execute();
    const r = await c.get(`/v1/reports/live?storeId=${storeId}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const l = r.body;
    assert.equal(l.queue.unassigned, 1);
    assert.equal(l.queue.needsHuman, 1);
    assert.equal(l.queue.waiting, 1, 'b waits; d had a reply after the customer, a is resolved');
    assert.ok(l.queue.oldestWaitingMinutes >= 0);
    assert.deepEqual(l.sla, { breached: 1, dueSoon: 1 });
    assert.equal(l.today.created, 3);
    assert.equal(l.today.resolved, 1);
    assert.equal(l.today.aiAutoReplies, 1);
    assert.equal(l.today.agentReplies, 1);
    assert.equal(l.today.aiShare, 0.5);
    assert.ok(l.today.medianFirstResponseMinutes !== undefined);
    const mine = l.agents.find((x: any) => x.id === me.id);
    assert.equal(mine.active, true);
    assert.equal(mine.open, 1);
    assert.equal(mine.repliesToday, 1);
    assert.equal(l.today.agentReplies, l.agents.reduce((s: number, x: any) => s + x.repliesToday, 0), 'agent replies add up per agent');
    assert.equal(l.timezone, 'UTC');
  });

  it('needs reports.read and respects store access', async () => {
    const other = (await c.post('/v1/stores', { name: 'Other' })).body.id;
    const roles = (await c.get('/v1/roles')).body;
    await c.post('/v1/users', { username: 'agentl', displayName: 'Agent L', password: 'Harbor-Lantern-93', roleIds: [roles.find((x: any) => x.code === 'agent').id], storeIds: [other] });
    const ag = new Client(base);
    await ag.login('agentl', 'Harbor-Lantern-93');
    const r = await ag.get(`/v1/reports/live?storeId=${storeId}`);
    assert.ok(r.status === 403 || r.status === 404, String(r.status));
  });
});
