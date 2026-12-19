import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { detectCarrier, trackingLink } from '../src/commerce/tracking.js';
import { withLinks } from '../src/commerce/order-view.js';

describe('tracking links', () => {
  it("keeps the store's own link", () => {
    assert.deepEqual(trackingLink({ carrier: 'UPS', number: '1Z999AA10123456784', url: 'https://shop.test/track/1' }), { url: 'https://shop.test/track/1', carrier: 'UPS', source: 'store' });
  });

  it('ignores unsafe store links and derives one instead', () => {
    const l = trackingLink({ carrier: 'UPS', number: '1Z999AA10123456784', url: 'javascript:alert(1)' });
    assert.equal(l?.source, 'carrier');
    assert.equal(l?.url, 'https://www.ups.com/track?tracknum=1Z999AA10123456784');
  });

  it('recognises carriers by name and by number format', () => {
    assert.equal(detectCarrier('FedEx Ground', '123456789012')?.code, 'fedex');
    assert.equal(detectCarrier('顺丰速运', 'SF1234567890123')?.code, 'sf_express');
    assert.equal(detectCarrier(null, '1Z999AA10123456784')?.code, 'ups');
    assert.equal(detectCarrier(null, 'rr123456785gb')?.code, 'royal_mail');
    assert.equal(detectCarrier('', '9400111899223197428490')?.code, 'usps');
    assert.equal(detectCarrier(null, 'YT2312345678901234')?.code, 'yunexpress');
    assert.equal(detectCarrier(null, '123456789012'), null, 'plain digits are ambiguous');
    const fedex = trackingLink({ carrier: 'FedEx', number: '1234 5678 9012', url: null });
    assert.equal(fedex?.url, 'https://www.fedex.com/fedextrack/?trknbr=123456789012');
    assert.equal(trackingLink({ carrier: null, number: 'RR123456785GB', url: null })?.carrier, 'Royal Mail');
  });

  it('falls back to a universal tracking page; nothing for junk numbers', () => {
    assert.deepEqual(trackingLink({ carrier: 'Local Courier', number: 'LC-55512', url: null }), { url: 'https://t.17track.net/en#nums=LC-55512', carrier: 'Local Courier', source: 'universal' });
    assert.equal(trackingLink({ carrier: 'x', number: '<script>', url: null }), null);
    assert.equal(trackingLink({ carrier: 'x', number: null, url: null }), null);
  });

  it('order views carry the links (console, AI tool, macros)', () => {
    const [t] = withLinks([{ carrier: 'DHL', number: 'JJD000390007794405780', url: null, status: 'in_transit' }]);
    assert.equal(t!.url, 'https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=JJD000390007794405780');
    assert.equal(t!.urlSource, 'carrier');
    assert.equal(t!.status, 'in_transit');
  });
});
