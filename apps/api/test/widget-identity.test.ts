import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { checkIdentity, identityHash } from '../src/widget/identity.js';
import { Client, drain, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('identity signatures', () => {
  const now = Date.parse('2026-12-19T00:00:00Z');
  const exp = Math.floor(now / 1000) + 3600;
  it('checks signature, expiry and window', () => {
    const h = identityHash('s3cret', 'Ann@Example.com ', exp);
    assert.equal(h, identityHash('s3cret', 'ann@example.com', exp), 'email normalised');
    assert.equal(checkIdentity('s3cret', 'ann@example.com', exp, h, now), 'ok');
    assert.equal(checkIdentity('s3cret', 'ann@example.com', exp, h.toUpperCase(), now), 'ok');
    assert.equal(checkIdentity('s3cret', 'bob@example.com', exp, h, now), 'bad_signature', 'bound to the email');
    assert.equal(checkIdentity('other', 'ann@example.com', exp, h, now), 'bad_signature');
    assert.equal(checkIdentity('s3cret', 'ann@example.com', exp + 1, h, now), 'bad_signature', 'bound to the expiry');
    assert.equal(checkIdentity('s3cret', 'ann@example.com', exp, 'xyz', now), 'bad_signature');
    assert.equal(checkIdentity('s3cret', 'ann@example.com', exp, h, now + 7200_000), 'expired');
    const far = Math.floor(now / 1000) + 40 * 86400;
    assert.equal(checkIdentity('s3cret', 'ann@example.com', far, identityHash('s3cret', 'ann@example.com', far), now), 'too_far');
  });
});

describe('widget identity verification', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let widget: any;
  let secret: string;
  const exp = () => Math.floor(Date.now() / 1000) + 3600;

  const visitor = async () => {
    const v = new Client(base);
    const token = (await v.post(`/v1/widget/${widget.publicKey}/session`, {})).body.visitorToken;
    const h = { 'x-visitor-token': token };
    return {
      v,
      h,
      send: (text: string) => v.req('POST', `/v1/widget/${widget.publicKey}/messages`, { text }, h),
      identify: (body: any) => v.req('POST', `/v1/widget/${widget.publicKey}/identify`, body, h),
    };
  };
  const signed = (email: string, s = secret, e = exp()) => ({ email, expires: e, identifierHash: identityHash(s, email, e) });
  const conversationOf = async (email: string) => (await c.get(`/v1/conversations?storeId=${storeId}&q=${encodeURIComponent(email)}`)).body.data;

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Id Store' })).body.id;
    widget = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'widget', name: 'Chat' })).body;
  });
  after(async () => {
    await app?.close();
  });

  it('is off until the channel has an identity secret; the secret is shown once', async () => {
    const a = await visitor();
    const r = await a.identify(signed('ann@example.com', 'nope'));
    assert.equal(r.status, 422);
    const rot = await c.post(`/v1/channels/${widget.id}/rotate-identity-secret`);
    assert.equal(rot.status, 200);
    secret = rot.body.identitySecret;
    assert.ok(secret.length >= 32);
    const ch = (await c.get(`/v1/channels/${widget.id}`)).body;
    assert.notEqual(ch.secrets.identitySecret, secret, 'masked afterwards');
  });

  it('a valid signature makes an anonymous visitor the verified customer, chats included', async () => {
    const a = await visitor();
    assert.equal((await a.send('Where is my order?')).status, 201);
    await drain(app);
    const r = await a.identify({ ...signed('Ann@Example.com'), name: 'Ann' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.verified, true);
    const convs = await conversationOf('ann@example.com');
    assert.equal(convs.length, 1, 'the anonymous chat moved to Ann');
    const detail = (await c.get(`/v1/customers/${convs[0].customer.id}`)).body;
    assert.equal(detail.verified, true);
    assert.equal(detail.email, 'ann@example.com');
    // The visitor keeps their thread and new messages land on Ann.
    assert.equal((await a.v.req('GET', `/v1/widget/${widget.publicKey}/messages`, undefined, a.h)).body.messages.length, 1);
    await a.send('Also, can I change the size?');
    await drain(app);
    assert.equal((await conversationOf('ann@example.com')).length, 1);
  });

  it('wrong, swapped, expired or rotated signatures stay unverified claims and are audited', async () => {
    const b = await visitor();
    const good = signed('bob@example.com');
    assert.equal((await b.identify({ ...good, email: 'mallory@example.com' })).body.verified, false, 'swapped email');
    assert.equal((await b.identify({ ...good, expires: good.expires + 60 })).body.verified, false, 'changed expiry');
    const past = Math.floor(Date.now() / 1000) - 10;
    assert.equal((await b.identify(signed('bob@example.com', secret, past))).body.verified, false, 'expired');
    assert.equal((await b.identify({ email: 'bob@example.com', identifierHash: good.identifierHash })).status, 422, 'expires is required');
    const old = secret;
    secret = (await c.post(`/v1/channels/${widget.id}/rotate-identity-secret`)).body.identitySecret;
    assert.equal((await b.identify(signed('bob@example.com', old))).body.verified, false, 'old secret');
    assert.equal((await conversationOf('mallory@example.com')).length, 0);
    const audit = (await c.get('/v1/audit?action=widget.identity_rejected&pageSize=50')).body;
    assert.ok((audit.data ?? audit).filter((x: any) => x.action === 'widget.identity_rejected').length >= 4);
    assert.equal((await b.identify(signed('bob@example.com'))).body.verified, true, 'new secret works');
  });

  it('a different shopper on the same device does not take over the previous chats', async () => {
    const d = await visitor();
    await d.identify(signed('dora@example.com'));
    await d.send('Dora question');
    await drain(app);
    const r = await d.identify(signed('eve@example.com'));
    assert.equal(r.body.verified, true);
    assert.equal((await conversationOf('dora@example.com')).length, 1, "Dora's chat stays with Dora");
    assert.equal((await conversationOf('eve@example.com')).length, 0);
    assert.equal((await d.v.req('GET', `/v1/widget/${widget.publicKey}/messages`, undefined, d.h)).body.messages.length, 0, 'Eve does not see it');
    // Dora on her other device keeps her own identity and chat.
    const other = await visitor();
    await other.identify(signed('dora@example.com'));
    const d2 = await visitor();
    await d2.identify(signed('dora@example.com'));
    await d2.identify(signed('frank@example.com'));
    assert.equal((await other.v.req('GET', `/v1/widget/${widget.publicKey}/messages`, undefined, other.h)).body.messages.length, 1, "Dora's other device still shows her chat");
  });

  it('visitors may only set customer attributes marked visitor-editable', async () => {
    await c.post('/v1/attributes', { appliesTo: 'customer', key: 'shoe_size', label: 'Shoe size', type: 'number', visitorEditable: true });
    await c.post('/v1/attributes', { appliesTo: 'customer', key: 'plan', label: 'Plan', type: 'list', options: ['gold', 'silver'] });
    assert.equal((await c.post('/v1/attributes', { appliesTo: 'conversation', key: 'x', label: 'X', type: 'text', visitorEditable: true })).status, 422);
    const f = await visitor();
    assert.equal((await f.identify({ customAttributes: { plan: 'gold' } })).status, 422);
    assert.equal((await f.identify({ customAttributes: { shoe_size: 'big' } })).status, 422);
    // A refused attribute fails the whole call before anything changes: the visitor stays anonymous.
    const refused = await f.identify({ ...signed('fay@example.com'), customAttributes: { plan: 'gold' } });
    assert.equal(refused.status, 422);
    assert.equal((await c.get(`/v1/customers?storeId=${storeId}&q=fay@example.com`)).body.data.length, 0, 'not verified or created');
    const ok = await f.identify({ ...signed('fay@example.com'), customAttributes: { shoe_size: 42 } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    const fay = (await c.get(`/v1/customers?storeId=${storeId}&q=fay@example.com`)).body.data[0];
    assert.deepEqual(fay.customAttributes, { shoe_size: 42 });
  });
});
