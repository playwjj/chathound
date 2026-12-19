import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { conditionMatches, parseConditionParam } from '../src/attributes/conditions.js';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('attribute conditions', () => {
  it('parses query parameters', () => {
    assert.deepEqual(parseConditionParam('customer.plan:eq:gold'), { target: 'customer', key: 'plan', op: 'eq', value: 'gold' });
    assert.deepEqual(parseConditionParam('conversation.note_url:eq:https://x.test/a:b'), { target: 'conversation', key: 'note_url', op: 'eq', value: 'https://x.test/a:b' });
    assert.deepEqual(parseConditionParam('conversation.warranty_no:set'), { target: 'conversation', key: 'warranty_no', op: 'set' });
    assert.throws(() => parseConditionParam('order.plan:eq:x'));
    assert.throws(() => parseConditionParam('customer.plan:like:x'));
    assert.throws(() => parseConditionParam('customer.plan:eq'));
    assert.throws(() => parseConditionParam('customer.amount:gt:abc'));
  });

  it('matches in memory like the SQL does', () => {
    const v = { plan: 'Gold', amount: 120, since: '2025-03-01', vip: true };
    const m = (s: string) => conditionMatches(parseConditionParam(`customer.${s}`), v);
    assert.equal(m('plan:eq:gold'), true, 'case-insensitive');
    assert.equal(m('plan:ne:gold'), false);
    assert.equal(m('missing:ne:gold'), true, 'ne matches records without a value');
    assert.equal(m('amount:gt:100'), true);
    assert.equal(m('amount:lt:100'), false);
    assert.equal(m('amount:eq:120.0'), true);
    assert.equal(m('since:lt:2025-06-01'), true);
    assert.equal(m('vip:eq:true'), true);
    assert.equal(m('missing:unset'), true);
    assert.equal(m('plan:set'), true);
  });
});

describe('custom attributes in filters, views, automation and macros', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  let seq = 0;

  const inbound = async (from: string, subject: string) => {
    const r = await new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, rawEmail({ from, to: 'help@use.test', subject, text: subject, messageId: `<u${++seq}@x>` }), {
      'content-type': 'message/rfc822',
      authorization: `Bearer ${email.inboundSecret}`,
    });
    assert.equal(r.status, 202, JSON.stringify(r.body));
    await drain(app);
    return r.body.conversationId as string;
  };

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Use Store' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Support', settings: { address: 'help@use.test' } })).body;
    await c.post('/v1/attributes', { appliesTo: 'customer', key: 'plan', label: 'Plan', type: 'list', options: ['gold', 'silver'] });
    await c.post('/v1/attributes', { appliesTo: 'conversation', key: 'refund_amount', label: 'Refund amount', type: 'number' });
    await c.post('/v1/attributes', { appliesTo: 'conversation', key: 'vip_handling', label: 'VIP handling', type: 'checkbox' });
    await c.post('/v1/attributes', { appliesTo: 'conversation', key: 'due', label: 'Due', type: 'date' });
  });
  after(async () => {
    await app?.close();
  });

  it('filters the conversation list by conversation and customer attributes', async () => {
    const a = await inbound('Ann <ann@example.com>', 'Refund please');
    const b = await inbound('Bob <bob@example.com>', 'Small refund');
    const cc = await inbound('Cy <cy@example.com>', 'Question');
    const customerOf = async (id: string) => (await c.get(`/v1/conversations/${id}`)).body.customer.id;
    await c.put(`/v1/customers/${await customerOf(a)}/attributes`, { values: { plan: 'gold' } });
    await c.put(`/v1/customers/${await customerOf(b)}/attributes`, { values: { plan: 'silver' } });
    await c.put(`/v1/conversations/${a}/attributes`, { values: { refund_amount: 250, due: '2026-12-01' } });
    await c.put(`/v1/conversations/${b}/attributes`, { values: { refund_amount: 20, due: '2027-01-15' } });
    const ids = async (...attrs: string[]) =>
      (await c.get(`/v1/conversations?storeId=${storeId}&${attrs.map((x) => `attr=${encodeURIComponent(x)}`).join('&')}`)).body.data.map((r: any) => r.id).sort();
    assert.deepEqual(await ids('customer.plan:eq:gold'), [a]);
    assert.deepEqual(await ids('customer.plan:ne:gold'), [b, cc].sort());
    assert.deepEqual(await ids('conversation.refund_amount:gt:100'), [a]);
    assert.deepEqual(await ids('conversation.refund_amount:lt:100'), [b]);
    assert.deepEqual(await ids('conversation.refund_amount:eq:250'), [a]);
    assert.deepEqual(await ids('conversation.refund_amount:unset'), [cc]);
    assert.deepEqual(await ids('conversation.due:lt:2027-01-01'), [a]);
    assert.deepEqual(await ids('conversation.refund_amount:set', 'customer.plan:eq:silver'), [b]);
    const bad = await c.get(`/v1/conversations?attr=${encodeURIComponent('customer.plan:like:x')}`);
    assert.equal(bad.status, 422);
    // Injection attempts in the key never reach SQL (key pattern), values are bound.
    assert.equal((await c.get(`/v1/conversations?attr=${encodeURIComponent("customer.plan') OR 1=1 --:eq:x")}`)).status, 422);
    assert.deepEqual(await ids("customer.plan:eq:x' OR '1'='1"), []);
  });

  it('saved views keep attribute conditions and count with them', async () => {
    const v = await c.post('/v1/views', { name: 'Gold customers', filters: { attributes: [{ target: 'customer', key: 'plan', op: 'eq', value: 'gold' }] } });
    assert.equal(v.status, 201, JSON.stringify(v.body));
    assert.deepEqual(v.body.filters.attributes, [{ target: 'customer', key: 'plan', op: 'eq', value: 'gold' }]);
    const list = (await c.get('/v1/views')).body;
    assert.equal(list.find((x: any) => x.id === v.body.id).count, 1);
    assert.equal((await c.post('/v1/views', { name: 'Bad', filters: { attributes: [{ target: 'x', key: 'plan', op: 'eq', value: 1 }] } })).status, 422);
  });

  it('automation: attribute conditions and a set-attributes action', async () => {
    const bad = await c.post('/v1/automation-rules', { storeId, name: 'Bad', conditions: {}, actions: { setAttributes: { unknown_key: 1 } } });
    assert.equal(bad.status, 422);
    const rule = await c.post('/v1/automation-rules', {
      storeId,
      name: 'Gold customers first',
      conditions: { attributes: [{ target: 'customer', key: 'plan', op: 'eq', value: 'gold' }] },
      actions: { priority: 'high', setAttributes: { vip_handling: true }, addTags: ['vip'] },
    });
    assert.equal(rule.status, 201, JSON.stringify(rule.body));
    const gold = await inbound('Ann <ann@example.com>', 'Another question');
    const silver = await inbound('Bob <bob@example.com>', 'Another one');
    const g = (await c.get(`/v1/conversations/${gold}`)).body;
    assert.equal(g.priority, 'high');
    assert.deepEqual(g.customAttributes, { vip_handling: true });
    assert.ok(g.tags.includes('vip'));
    const s = (await c.get(`/v1/conversations/${silver}`)).body;
    assert.equal(s.priority, 'normal');
    assert.deepEqual(s.customAttributes, {});
  });

  it('macros render attribute variables', async () => {
    const conv = (await c.get(`/v1/conversations?storeId=${storeId}&attr=${encodeURIComponent('conversation.refund_amount:gt:100')}`)).body.data[0];
    const macro = await c.post('/v1/macros', { name: 'Refund', body: 'Refund of {{conversation.attr.refund_amount}} for a {{customer.attr.plan}} member{{customer.attr.missing}}.' });
    assert.equal(macro.status, 201, JSON.stringify(macro.body));
    const r = await c.post(`/v1/conversations/${conv.id}/render-macro`, { macroId: macro.body.id });
    assert.equal(r.body.text, 'Refund of 250 for a gold member.');
  });
});
