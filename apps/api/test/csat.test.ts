import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('CSAT surveys and team report', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  let OUTBOX: any[];
  let seq = 0;

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    ({ FAKE_OUTBOX: OUTBOX } = await import('../src/email/email.service.js'));
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Rated Store' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@rated.test' } })).body;
    const store = (await c.get(`/v1/stores/${storeId}`)).body;
    const r = await c.patch(`/v1/stores/${storeId}`, { autoReply: { ...store.autoReply, csat: { enabled: true, delayMinutes: 0, text: 'Rate us please' } } });
    assert.equal(r.body.autoReply.csat.enabled, true);
  });
  after(async () => {
    await app?.close();
  });

  const conversation = async (from: string) => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from, to: 'help@rated.test', subject: 'Help', text: 'Need help', messageId: `<c${++seq}@x>` }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    await drain(app);
    return r.body.conversationId as string;
  };
  const tokenFrom = (mail: any) => /\/rate\/([A-Za-z0-9_-]+)/.exec(mail.text)![1]!;

  let token: string;
  let convId: string;
  it('sends a rating link after "send and resolve", once', async () => {
    convId = await conversation('rita@example.com');
    // Resolved without any reply: nothing to rate.
    await c.patch(`/v1/conversations/${convId}`, { status: 'resolved' });
    await drain(app);
    assert.equal(OUTBOX.filter((m) => m.subject.includes('how did we do')).length, 0);
    await c.patch(`/v1/conversations/${convId}`, { status: 'open' });
    await c.post(`/v1/conversations/${convId}/reply`, { text: 'All sorted!', status: 'resolved' });
    await drain(app);
    const surveys = OUTBOX.filter((m) => m.subject.includes('how did we do'));
    assert.equal(surveys.length, 1);
    assert.equal(surveys[0].to, 'rita@example.com');
    assert.match(surveys[0].text, /Rate us please/);
    assert.match(surveys[0].text, /http:\/\/help\.test\/rate\//);
    token = tokenFrom(surveys[0]);
    // Resolving again the same day does not send another.
    await c.patch(`/v1/conversations/${convId}`, { status: 'open' });
    await c.patch(`/v1/conversations/${convId}`, { status: 'resolved' });
    await drain(app);
    assert.equal(OUTBOX.filter((m) => m.subject.includes('how did we do')).length, 1);
  });

  it('public page records the rating; bad tokens and values are refused', async () => {
    const pub = new Client(base);
    assert.equal((await pub.get('/v1/csat/not-a-token')).status, 404);
    const v = await pub.get(`/v1/csat/${token}`);
    assert.deepEqual(v.body, { storeName: 'Rated Store', rating: null, comment: null, answered: false });
    assert.equal((await pub.post(`/v1/csat/${token}`, { rating: 7 })).status, 422);
    const a = await pub.post(`/v1/csat/${token}`, { rating: 5, comment: 'Fast and friendly' });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.answered, true);
    const msgs = (await c.get(`/v1/conversations/${convId}/messages`)).body;
    assert.ok(msgs.some((m: any) => m.kind === 'event' && /rated 5\/5/.test(m.text)));
    assert.equal((await c.get(`/v1/conversations/${convId}/csat`)).body[0].rating, 5);
  });

  it('a conversation reopened before the delay is not surveyed', async () => {
    const store = (await c.get(`/v1/stores/${storeId}`)).body;
    await c.patch(`/v1/stores/${storeId}`, { autoReply: { ...store.autoReply, csat: { ...store.autoReply.csat, delayMinutes: 60 } } });
    const id = await conversation('sam@example.com');
    await c.post(`/v1/conversations/${id}/reply`, { text: 'Done', status: 'resolved' });
    await c.patch(`/v1/conversations/${id}`, { status: 'open' });
    const { CsatService } = await import('../src/csat/csat.service.js');
    const { DATABASE } = await import('../src/db/database.js');
    const db = app.get(DATABASE);
    const s = await db.selectFrom('csat_surveys').selectAll().where('conversation_id', '=', id).executeTakeFirstOrThrow();
    const job = await db.selectFrom('jobs').select('payload').where('type', '=', 'csat.send').orderBy('created_at', 'desc').executeTakeFirstOrThrow();
    const r = await app.get(CsatService).send(s.id, JSON.parse(job.payload).token);
    assert.deepEqual(r, { skipped: 'conversation reopened' });
  });

  it('team report: volumes, first response, per agent, CSAT', async () => {
    const r = await c.get(`/v1/reports/team?storeId=${storeId}`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.conversations.created, 2);
    assert.equal(r.body.conversations.byChannel.email, 2);
    assert.ok(r.body.conversations.medianFirstResponseMinutes !== null);
    const admin = r.body.agents.find((a: any) => a.name === 'Admin');
    assert.equal(admin.replies, 2);
    assert.deepEqual(admin.csat, { responses: 1, average: 5 });
    assert.equal(r.body.csat.average, 5);
    assert.equal(r.body.csat.satisfiedRate, 100);
    const comments = await c.get(`/v1/reports/csat-comments?storeId=${storeId}`);
    assert.equal(comments.body[0].comment, 'Fast and friendly');
  });
});
