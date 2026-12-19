import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { greetingFor, normaliseGreetingRules } from '../src/widget/greeting-rules.js';
import { Client, resetDatabase, startApp, testEnv } from './helpers.js';

testEnv();

describe('greeting rule matching', () => {
  const rules = normaliseGreetingRules([
    { match: 'prefix', path: '/products/', greeting: 'Questions about this product?' },
    { match: 'contains', path: 'checkout', greeting: 'Need help paying?' },
    { match: 'contains', path: '/products/gift', greeting: 'Never reached: the prefix rule above wins' },
  ]);
  it('first match wins, case-insensitive, otherwise the default', () => {
    assert.equal(greetingFor(rules, '/products/gift-card', 'Hi'), 'Questions about this product?');
    assert.equal(greetingFor(rules, '/Products/Shoe', 'Hi'), 'Questions about this product?');
    assert.equal(greetingFor(rules, '/cart/CHECKOUT/step-2', 'Hi'), 'Need help paying?');
    assert.equal(greetingFor(rules, '/collections/products/', 'Hi'), 'Hi', 'prefix means the start of the path');
    assert.equal(greetingFor(rules, '/', 'Hi'), 'Hi');
    assert.equal(greetingFor(undefined, '/x', 'Hi'), 'Hi');
    assert.equal(greetingFor(normaliseGreetingRules([{ match: 'contains', path: 'café', greeting: 'Bonjour' }]), '/caf%C3%A9/menu', 'Hi'), 'Bonjour');
  });
  it('rejects bad rules', () => {
    assert.throws(() => normaliseGreetingRules('x'), /list/);
    assert.throws(() => normaliseGreetingRules([{ match: 'regex', path: '/a', greeting: 'x' }]), /contains or prefix/);
    assert.throws(() => normaliseGreetingRules([{ path: '', greeting: 'x' }]), /path/);
    assert.throws(() => normaliseGreetingRules([{ path: '/a', greeting: ' ' }]), /greeting/);
    assert.throws(() => normaliseGreetingRules(Array.from({ length: 21 }, () => ({ path: '/a', greeting: 'x' }))), /At most 20/);
    assert.deepEqual(normaliseGreetingRules([{ path: ' /a ', greeting: ' Hey ' }]), [{ match: 'contains', path: '/a', greeting: 'Hey' }]);
  });
});

describe('greeting rules in the widget channel', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;

  before(async () => {
    await resetDatabase();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Greet Store' })).body.id;
  });
  after(async () => {
    await app?.close();
  });

  it('saves, validates and serves rules in the widget config', async () => {
    const bad = await c.post(`/v1/stores/${storeId}/channels`, { kind: 'widget', name: 'Chat', settings: { greetingRules: [{ match: 'glob', path: '/a', greeting: 'x' }] } });
    assert.equal(bad.status, 422);
    const ch = await c.post(`/v1/stores/${storeId}/channels`, { kind: 'widget', name: 'Chat', settings: { greetingRules: [{ match: 'prefix', path: '/products/', greeting: 'About this product?' }] } });
    assert.equal(ch.status, 201, JSON.stringify(ch.body));
    const cfg = (await new Client(base).get(`/v1/widget/${ch.body.publicKey}/config`)).body;
    assert.deepEqual(cfg.greetingRules, [{ match: 'prefix', path: '/products/', greeting: 'About this product?' }]);
    assert.equal(cfg.greeting, 'Hi! How can we help you today?');
    // Updating other settings keeps the rules; an empty list clears them.
    assert.equal((await c.patch(`/v1/channels/${ch.body.id}`, { settings: { color: '#112233' } })).status, 200);
    assert.equal((await new Client(base).get(`/v1/widget/${ch.body.publicKey}/config`)).body.greetingRules.length, 1);
    await c.patch(`/v1/channels/${ch.body.id}`, { settings: { greetingRules: [] } });
    assert.deepEqual((await new Client(base).get(`/v1/widget/${ch.body.publicKey}/config`)).body.greetingRules, []);
  });
});
