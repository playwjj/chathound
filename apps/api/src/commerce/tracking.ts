/**
 * Tracking links for shipments the store reported without one (common with
 * WooCommerce and manual fulfilments). The carrier is taken from the store's
 * carrier name, else recognised from the number's format; unknown carriers
 * fall back to a universal tracking page. Nothing is fetched: these are links
 * the customer or agent opens.
 */

interface Carrier {
  code: string;
  name: string;
  /** Lowercased store carrier names that mean this carrier. */
  names: RegExp;
  /** Number formats specific enough to identify the carrier on their own. */
  pattern?: RegExp;
  url: (n: string) => string;
}

const enc = encodeURIComponent;

const CARRIERS: Carrier[] = [
  { code: 'ups', name: 'UPS', names: /\bups\b/, pattern: /^1Z[0-9A-Z]{16}$/, url: (n) => `https://www.ups.com/track?tracknum=${enc(n)}` },
  { code: 'usps', name: 'USPS', names: /\busps\b|postal service/, pattern: /^(9[1-5]\d{18,20}|(EA|EC|CP|RA|LZ)\d{9}US)$/, url: (n) => `https://tools.usps.com/go/TrackConfirmAction?tLabels=${enc(n)}` },
  { code: 'fedex', name: 'FedEx', names: /fed\s?ex/, url: (n) => `https://www.fedex.com/fedextrack/?trknbr=${enc(n)}` },
  { code: 'dhl', name: 'DHL', names: /\bdhl\b/, pattern: /^(JJD\d{18}|JVGL\d{14,})$/, url: (n) => `https://www.dhl.com/global-en/home/tracking/tracking-express.html?submit=1&tracking-id=${enc(n)}` },
  { code: 'royal_mail', name: 'Royal Mail', names: /royal\s?mail/, pattern: /^[A-Z]{2}\d{9}GB$/, url: (n) => `https://www.royalmail.com/track-your-item#/tracking-results/${enc(n)}` },
  { code: 'canada_post', name: 'Canada Post', names: /canada\s?post|postes canada/, pattern: /^[A-Z]{2}\d{9}CA$/, url: (n) => `https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor=${enc(n)}` },
  { code: 'australia_post', name: 'Australia Post', names: /australia\s?post|auspost/, pattern: /^[A-Z]{2}\d{9}AU$/, url: (n) => `https://auspost.com.au/mypost/track/details/${enc(n)}` },
  { code: 'deutsche_post', name: 'Deutsche Post', names: /deutsche\s?post/, pattern: /^[A-Z]{2}\d{9}DE$/, url: (n) => `https://www.deutschepost.de/de/s/sendungsverfolgung.html?piececode=${enc(n)}` },
  { code: 'sf_express', name: 'SF Express', names: /\bsf\b|sf express|顺丰/, pattern: /^SF\d{12,15}$/, url: (n) => `https://www.sf-express.com/chn/en/waybill/waybill-detail/${enc(n)}` },
  { code: 'china_post', name: 'China Post / EMS', names: /china\s?post|\bems\b|中国邮政/, pattern: /^[A-Z]{2}\d{9}CN$/, url: (n) => `https://t.17track.net/en#nums=${enc(n)}` },
  { code: 'yunexpress', name: 'YunExpress', names: /yun\s?express|云途/, pattern: /^YT\d{16}$/, url: (n) => `https://www.yuntrack.com/parcelTracking?id=${enc(n)}` },
  { code: 'dpd', name: 'DPD', names: /\bdpd\b/, url: (n) => `https://tracking.dpd.de/status/en_US/parcel/${enc(n)}` },
  { code: 'gls', name: 'GLS', names: /\bgls\b/, url: (n) => `https://gls-group.com/track/${enc(n)}` },
  { code: 'postnl', name: 'PostNL', names: /post\s?nl/, url: (n) => `https://postnl.post/tracktrace?barcodes=${enc(n)}` },
];

const universal = (n: string) => `https://t.17track.net/en#nums=${enc(n)}`;

export interface TrackingLink {
  url: string;
  carrier: string | null;
  /** The link came from the store, from a known carrier, or is the universal fallback. */
  source: 'store' | 'carrier' | 'universal';
}

export function detectCarrier(carrierName: string | null | undefined, number: string): Carrier | null {
  const name = (carrierName ?? '').toLowerCase();
  if (name) {
    const byName = CARRIERS.find((c) => c.names.test(name));
    if (byName) return byName;
  }
  const n = number.replace(/\s+/g, '').toUpperCase();
  return CARRIERS.find((c) => c.pattern?.test(n)) ?? null;
}

/** The store's own link when it gave one (http/https only), else one derived from carrier and number. */
export function trackingLink(t: { carrier: string | null; number: string | null; url: string | null }): TrackingLink | null {
  if (t.url && /^https?:\/\//i.test(t.url)) return { url: t.url, carrier: t.carrier, source: 'store' };
  const number = t.number?.replace(/\s+/g, '');
  if (!number || !/^[A-Za-z0-9-]{6,40}$/.test(number)) return null;
  const c = detectCarrier(t.carrier, number);
  if (c) return { url: c.url(number.toUpperCase()), carrier: t.carrier ?? c.name, source: 'carrier' };
  return { url: universal(number), carrier: t.carrier, source: 'universal' };
}
