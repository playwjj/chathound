import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';
import { fakeModel, installFakes } from './fakes.js';

testEnv();

function mboxMessage(opts: { from: string; to: string; subject: string; date: string; id: string; inReplyTo?: string; text: string; attach?: boolean }) {
  const head = [`From ${opts.from.replace(/.*</, '').replace('>', '')} ${new Date(opts.date).toUTCString()}`, `From: ${opts.from}`, `To: ${opts.to}`, `Subject: ${opts.subject}`, `Date: ${new Date(opts.date).toUTCString()}`, `Message-ID: ${opts.id}`];
  if (opts.inReplyTo) head.push(`In-Reply-To: ${opts.inReplyTo}`, `References: ${opts.inReplyTo}`);
  if (!opts.attach) return [...head, 'Content-Type: text/plain; charset=utf-8', '', opts.text, ''].join('\n');
  return [
    ...head,
    'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b1"',
    '',
    '--b1',
    'Content-Type: text/plain; charset=utf-8',
    '',
    opts.text,
    '--b1',
    'Content-Type: image/png',
    'Content-Disposition: attachment; filename="photo.png"',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('fake-png').toString('base64'),
    '--b1--',
    '',
  ].join('\n');
}

describe('history import', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let channel: any;
  let OUTBOX: any[];

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = installFakes();
    ({ app, base } = await startApp());
    ({ FAKE_OUTBOX: OUTBOX } = await import('../src/email/email.service.js'));
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Import Store' })).body.id;
    channel = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@shop.test' } })).body;
    // AI fully on with auto-replies: an import must still trigger nothing.
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { enabled: true, autoReply: true, main: { baseUrl: 'https://llm.test/v1', apiKey: 'k', model: 'm' } });
    await c.post('/v1/webhooks', { url: 'https://hooks.test/x', events: ['conversation.created', 'message.created'] });
  });
  after(async () => {
    await app?.close();
  });

  const upload = async (format: string, name: string, content: string, extra: Record<string, string> = {}) => {
    const form = new FormData();
    form.append('channelId', channel.id);
    form.append('format', format);
    for (const [k, v] of Object.entries(extra)) form.append(k, v);
    form.append('file', new Blob([content]), name);
    const r = await c.post('/v1/imports', form);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await drain(app);
    return (await c.get(`/v1/imports/${r.body.id}`)).body;
  };

  const mbox = [
    mboxMessage({ from: 'Ann <ann@example.com>', to: 'help@shop.test', subject: 'Broken zipper', date: '2025-03-01T10:00:00Z', id: '<a1@ex>', text: 'My zipper broke.', attach: true }),
    mboxMessage({ from: 'Bob Agent <bob@shop.test>', to: 'ann@example.com', subject: 'Re: Broken zipper', date: '2025-03-01T12:00:00Z', id: '<a2@shop>', inReplyTo: '<a1@ex>', text: 'Sorry! A replacement is on its way.\n\nOn Sat, Ann wrote:\n> My zipper broke.' }),
    mboxMessage({ from: 'Ann <ann@example.com>', to: 'help@shop.test', subject: 'Re: Broken zipper', date: '2025-03-02T09:00:00Z', id: '<a3@ex>', inReplyTo: '<a2@shop>', text: '>From now on I will be careful. Thanks!' }),
    mboxMessage({ from: 'Cy <cy@example.com>', to: 'help@shop.test', subject: 'Invoice please', date: '2025-04-01T08:00:00Z', id: '<c1@ex>', text: 'Can I get an invoice?' }),
    mboxMessage({ from: 'bob@shop.test', to: 'help@shop.test', subject: 'internal', date: '2025-04-02T08:00:00Z', id: '<i1@shop>', text: 'note to self' }),
  ].join('\n');

  let annConv: any;
  it('MBOX: threads, directions, original times, attachments; nothing is triggered', async () => {
    assert.equal((await c.post('/v1/imports', (() => { const f = new FormData(); f.append('channelId', channel.id); f.append('format', 'mbox'); return f; })())).status, 422);
    const run = await upload('mbox', 'takeout.mbox', mbox, { ourAddresses: 'bob@shop.test' });
    assert.equal(run.status, 'done', JSON.stringify(run));
    assert.deepEqual({ messages: run.stats.messages, imported: run.stats.imported, conversations: run.stats.conversations }, { messages: 4, imported: 4, conversations: 2 });

    const list = (await c.get(`/v1/conversations?storeId=${storeId}&tag=imported`)).body;
    assert.equal(list.total, 2);
    annConv = list.data.find((x: any) => x.customer.email === 'ann@example.com');
    const conv = (await c.get(`/v1/conversations/${annConv.id}`)).body;
    assert.equal(conv.status, 'resolved');
    assert.equal(conv.messageCount, 3);
    assert.equal(new Date(conv.createdAt).toISOString(), '2025-03-01T10:00:00.000Z');
    assert.equal(new Date(conv.firstResponseAt).toISOString(), '2025-03-01T12:00:00.000Z');
    const msgs = (await c.get(`/v1/conversations/${annConv.id}/messages`)).body;
    assert.deepEqual(msgs.map((m: any) => m.direction), ['in', 'out', 'in']);
    assert.equal(msgs[1].senderName, 'Bob Agent');
    assert.equal(msgs[1].text, 'Sorry! A replacement is on its way.');
    assert.equal(msgs[2].text, 'From now on I will be careful. Thanks!'); // mboxrd >From unquoted
    assert.equal(msgs[0].attachments[0].filename, 'photo.png');

    assert.equal(OUTBOX.length, 0, 'no mail sent');
    assert.equal(fakeModel.requests.length, 0, 'no AI calls');
    assert.equal((await c.get('/v1/jobs?type=webhook.deliver')).body.total, 0, 'no webhooks');
    assert.equal((await c.get('/v1/jobs?type=conversation.inbound')).body.total, 0, 'no pipeline');
  });

  it('MBOX: re-running the same file imports nothing new; a later real reply joins the imported thread', async () => {
    const again = await upload('mbox', 'takeout.mbox', mbox, { ourAddresses: 'bob@shop.test' });
    assert.deepEqual({ imported: again.stats.imported, skipped: again.stats.skipped, conversations: again.stats.conversations }, { imported: 0, skipped: 4, conversations: 0 });
    const r = await new Client(base).req('POST', `/v1/inbound/email/${channel.publicKey}`, rawEmail({ from: 'ann@example.com', to: 'help@shop.test', subject: 'Re: Broken zipper', text: 'The replacement also broke', messageId: '<a4@ex>', inReplyTo: '<a3@ex>' }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${channel.inboundSecret}`,
    });
    assert.equal(r.body.conversationId, annConv.id);
    assert.equal((await c.get(`/v1/conversations/${annConv.id}`)).body.status, 'open');
  });

  it('CSV: one row per message, keyed conversations, status, tags; re-run safe', async () => {
    const csv = [
      'conversation_id,message_id,created_at,direction,customer_email,customer_name,author,subject,body,status,tags',
      'T-1,1,2024-11-01T09:00:00Z,in,dee@example.com,Dee,,Sizing,"Is size M ok for 1,70m?",open,sizing;vip',
      'T-1,2,2024-11-01T09:30:00Z,out,dee@example.com,Dee,Eve,Sizing,"Yes, M fits ""most"" people at 1,70m.",open,sizing;vip',
      'T-2,3,2024-12-24T18:00:00Z,in,,Walk-in,,Gift wrap,"Do you gift wrap?\nThanks",resolved,',
    ].join('\n');
    const run = await upload('csv', 'helpscout.csv', csv);
    assert.equal(run.status, 'done', JSON.stringify(run));
    assert.deepEqual([run.stats.imported, run.stats.conversations], [3, 2]);
    const list = (await c.get(`/v1/conversations?storeId=${storeId}&q=Sizing`)).body;
    const dee = (await c.get(`/v1/conversations/${list.data[0].id}`)).body;
    assert.equal(dee.status, 'open');
    assert.deepEqual(dee.tags.sort(), ['imported']);
    const msgs = (await c.get(`/v1/conversations/${dee.id}/messages`)).body;
    assert.equal(msgs[1].text, 'Yes, M fits "most" people at 1,70m.');
    const again = await upload('csv', 'helpscout.csv', csv);
    assert.deepEqual([again.stats.imported, again.stats.skipped], [0, 3]);
    const bad = await upload('csv', 'bad.csv', 'id,text\n1,hello');
    assert.equal(bad.status, 'failed');
    assert.match(bad.error, /missing the column "conversation_id"/);
  });

  it('JSON and NDJSON conversations', async () => {
    const json = JSON.stringify({
      conversations: [
        { id: 'G-9', subject: 'Late parcel', customer: { email: 'fay@example.com', name: 'Fay' }, messages: [{ id: 'x', createdAt: '2025-01-05T10:00:00Z', direction: 'in', body: 'Late again' }, { id: 'y', createdAt: '2025-01-05T10:20:00Z', direction: 'out', author: 'Gus', body: 'On it' }] },
      ],
    });
    const run = await upload('json', 'gorgias.json', json, { tag: 'Gorgias' });
    assert.equal(run.status, 'done', JSON.stringify(run));
    const conv = (await c.get(`/v1/conversations?storeId=${storeId}&tag=gorgias`)).body.data[0];
    assert.equal(conv.customer.email, 'fay@example.com');
    const nd = '{"id":"N1","customer":{"email":"gil@example.com"},"messages":[{"createdAt":"2025-02-01T00:00:00Z","direction":"in","body":"hi"}]}\n{"id":"N2","customer":{"email":"gil@example.com"},"messages":[{"createdAt":"2025-02-02T00:00:00Z","direction":"in","body":"again"}]}';
    const r2 = await upload('json', 'x.ndjson', nd);
    assert.deepEqual([r2.status, r2.stats.conversations], ['done', 2]);
    const bad = await upload('json', 'bad.json', '{"conversations":[{"id":"Z","messages":[{"createdAt":"nope","direction":"in","body":"x"}]}]}');
    assert.equal(bad.status, 'failed');
    assert.match(bad.error, /invalid date/);
  });
});
