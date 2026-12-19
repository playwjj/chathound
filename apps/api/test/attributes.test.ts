import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { coerce } from '../src/attributes/attributes.service.js';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

/** ApiError keeps its message in the response body. */
const says = (re: RegExp) => (e: any) => re.test(JSON.stringify(e?.getResponse?.() ?? e?.message));

describe('custom attribute values', () => {
  const def = (type: string, options: string[] = []) => ({ key: 'k', label: 'Field', type: type as any, options });
  it('coerces and validates by type', () => {
    assert.equal(coerce(def('number'), '42.5'), 42.5);
    assert.throws(() => coerce(def('number'), 'abc'), says(/number/));
    assert.equal(coerce(def('checkbox'), 'true'), true);
    assert.equal(coerce(def('date'), '2026-02-28'), '2026-02-28');
    assert.throws(() => coerce(def('date'), '28/02/2026'), says(/YYYY-MM-DD/));
    assert.equal(coerce(def('list', ['gold', 'silver']), 'gold'), 'gold');
    assert.throws(() => coerce(def('list', ['gold']), 'bronze'), says(/one of: gold/));
    assert.throws(() => coerce(def('link'), 'javascript:alert(1)'), says(/http/));
    assert.equal(coerce(def('text'), '  hi  '), 'hi');
    assert.equal(coerce(def('text'), ''), null);
    assert.equal(coerce(def('number'), null), null);
  });
});

describe('custom attributes', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let conv: any;

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Attr Store' })).body.id;
    const email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Support', settings: { address: 'help@attr.test' } })).body;
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from: 'Vera <vera@example.com>', to: 'help@attr.test', subject: 'Warranty', text: 'My kettle broke', messageId: '<a1@x>' }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    await drain(app);
    conv = (await c.get(`/v1/conversations?storeId=${storeId}`)).body.data[0];
  });
  after(async () => {
    await app?.close();
  });

  it('admins define attributes; keys are unique per target and fixed', async () => {
    const plan = await c.post('/v1/attributes', { appliesTo: 'customer', key: 'plan', label: 'Plan', type: 'list', options: ['gold', 'silver', 'gold'] });
    assert.equal(plan.status, 201, JSON.stringify(plan.body));
    assert.deepEqual(plan.body.options, ['gold', 'silver']);
    assert.equal((await c.post('/v1/attributes', { appliesTo: 'customer', key: 'plan', label: 'Again', type: 'text' })).status, 422);
    assert.equal((await c.post('/v1/attributes', { appliesTo: 'customer', key: 'Bad Key', label: 'X', type: 'text' })).status, 422);
    assert.equal((await c.post('/v1/attributes', { appliesTo: 'customer', key: 'tier', label: 'Tier', type: 'list' })).status, 422, 'list needs options');
    // Same key on the other target is fine.
    assert.equal((await c.post('/v1/attributes', { appliesTo: 'conversation', key: 'plan', label: 'Plan at the time', type: 'text' })).status, 201);
    await c.post('/v1/attributes', { appliesTo: 'customer', key: 'vip_since', label: 'VIP since', type: 'date' });
    await c.post('/v1/attributes', { appliesTo: 'conversation', key: 'warranty_no', label: 'Warranty number', type: 'text' });
    await c.post('/v1/attributes', { appliesTo: 'conversation', key: 'replacement_sent', label: 'Replacement sent', type: 'checkbox' });
    const list = (await c.get('/v1/attributes?appliesTo=conversation')).body;
    assert.deepEqual(list.map((a: any) => a.key), ['plan', 'warranty_no', 'replacement_sent']);
    const renamed = await c.patch(`/v1/attributes/${plan.body.id}`, { label: 'Membership', options: ['gold', 'silver', 'bronze'] });
    assert.equal(renamed.body.label, 'Membership');
    assert.equal((await c.patch(`/v1/attributes/${plan.body.id}`, { type: 'text' })).status, 422, 'type is fixed');
  });

  it('values are validated, merged and shown on the customer and the conversation', async () => {
    const customerId = conv.customer.id;
    const bad = await c.put(`/v1/customers/${customerId}/attributes`, { values: { plan: 'platinum' } });
    assert.equal(bad.status, 422);
    assert.equal((await c.put(`/v1/customers/${customerId}/attributes`, { values: { nope: 1 } })).status, 422);
    const ok = await c.put(`/v1/customers/${customerId}/attributes`, { values: { plan: 'gold', vip_since: '2025-03-01' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    await c.put(`/v1/customers/${customerId}/attributes`, { values: { plan: 'silver' } });
    assert.deepEqual((await c.get(`/v1/customers/${customerId}`)).body.customAttributes, { plan: 'silver', vip_since: '2025-03-01' });

    await c.put(`/v1/conversations/${conv.id}/attributes`, { values: { warranty_no: 'W-7781', replacement_sent: 'true' } });
    const detail = (await c.get(`/v1/conversations/${conv.id}`)).body;
    assert.deepEqual(detail.customAttributes, { warranty_no: 'W-7781', replacement_sent: true });
    assert.equal(detail.customer.customAttributes.plan, 'silver');
    // null clears.
    await c.put(`/v1/conversations/${conv.id}/attributes`, { values: { replacement_sent: null } });
    assert.deepEqual((await c.get(`/v1/conversations/${conv.id}`)).body.customAttributes, { warranty_no: 'W-7781' });
  });

  it('deleting a definition removes its values everywhere', async () => {
    const defs = (await c.get('/v1/attributes?appliesTo=customer')).body;
    const vip = defs.find((d: any) => d.key === 'vip_since');
    assert.equal((await c.del(`/v1/attributes/${vip.id}`)).status, 204);
    assert.deepEqual((await c.get(`/v1/customers/${conv.customer.id}`)).body.customAttributes, { plan: 'silver' });
  });

  it('agents without settings rights can fill values but not define attributes', async () => {
    const roles = (await c.get('/v1/roles')).body;
    const agentRole = roles.find((r: any) => r.code === 'agent');
    await c.post('/v1/users', { username: 'agent1', displayName: 'Agent', password: 'Harbor-Lantern-93', roleIds: [agentRole.id] });
    const a = new Client(base);
    await a.login('agent1', 'Harbor-Lantern-93');
    assert.equal((await a.get('/v1/attributes')).status, 200);
    assert.equal((await a.post('/v1/attributes', { appliesTo: 'customer', key: 'x', label: 'X', type: 'text' })).status, 403);
    assert.equal((await a.put(`/v1/conversations/${conv.id}/attributes`, { values: { warranty_no: 'W-1' } })).status, 200);
  });
});
