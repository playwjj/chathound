import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { evaluateDkim, evaluateDmarc, evaluateSpf, normaliseDomain } from '../src/email/deliverability.js';

describe('deliverability check', () => {
  it('normalises domains from addresses and URLs', () => {
    assert.equal(normaliseDomain('support@Shop.com'), 'shop.com');
    assert.equal(normaliseDomain('https://shop.com/help'), 'shop.com');
    assert.equal(normaliseDomain(' shop.com. '), 'shop.com');
    assert.equal(normaliseDomain('not a domain'), null);
    assert.equal(normaliseDomain(''), null);
  });

  it('SPF: pass, missing, weak and duplicate', () => {
    assert.equal(evaluateSpf('shop.com', [['v=spf1 include:_spf.google.com -all']]).status, 'pass');
    assert.equal(evaluateSpf('shop.com', [['google-site-verification=abc']]).status, 'missing');
    assert.equal(evaluateSpf('shop.com', [['v=spf1 include:x +all']]).status, 'warn');
    assert.equal(evaluateSpf('shop.com', [['v=spf1 include:x']]).status, 'warn');
    assert.equal(evaluateSpf('shop.com', [['v=spf1 -all'], ['v=spf1 ~all']]).status, 'warn');
    assert.match(evaluateSpf('shop.com', []).suggestion ?? '', /v=spf1/);
  });

  it('DMARC: pass, monitoring-only and missing', () => {
    assert.equal(evaluateDmarc('shop.com', [['v=DMARC1; p=reject; rua=mailto:d@shop.com']]).status, 'pass');
    assert.equal(evaluateDmarc('shop.com', [['v=DMARC1; p=none']]).status, 'warn');
    const missing = evaluateDmarc('shop.com', []);
    assert.equal(missing.status, 'missing');
    assert.match(missing.suggestion ?? '', /_dmarc\.shop\.com/);
  });

  it('DKIM: needs a selector, then pass / revoked / missing', () => {
    assert.equal(evaluateDkim('shop.com', null, null).status, 'unknown');
    assert.equal(evaluateDkim('shop.com', 'google', [['v=DKIM1; k=rsa; p=MIGfMA0GCSq']]).status, 'pass');
    assert.equal(evaluateDkim('shop.com', 'google', [['v=DKIM1; k=rsa; p=']]).status, 'warn');
    assert.equal(evaluateDkim('shop.com', 'google', []).status, 'missing');
  });
});
