/**
 * Email deliverability self-check: SPF / DKIM / DMARC DNS records for the
 * sending domain. Pure evaluation over TXT records so it can be unit-tested
 * without DNS; EmailService does the actual lookups.
 */

export type CheckStatus = 'pass' | 'warn' | 'missing' | 'unknown';

export interface RecordCheck {
  status: CheckStatus;
  /** The record found, when there is one. */
  record: string | null;
  /** What to do about it, in plain words. */
  hint: string;
  /** Example record to add, when one is missing or weak. */
  suggestion: string | null;
}

export interface DeliverabilityReport {
  domain: string;
  spf: RecordCheck;
  dkim: RecordCheck & { selector: string | null };
  dmarc: RecordCheck;
}

/** Accept "support@shop.com", "https://shop.com/x" or "shop.com" and return the bare domain. */
export function normaliseDomain(input: string): string | null {
  let s = String(input ?? '').trim().toLowerCase();
  if (!s) return null;
  if (s.includes('@')) s = s.split('@').pop()!;
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split('/')[0]!.split(':')[0]!.replace(/\.$/, '');
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(s)) return null;
  return s;
}

const flat = (records: string[][]) => records.map((parts) => parts.join('').trim());

export function evaluateSpf(domain: string, records: string[][]): RecordCheck {
  const found = flat(records).filter((r) => /^v=spf1(\s|$)/i.test(r));
  if (found.length === 0) {
    return {
      status: 'missing',
      record: null,
      hint: 'No SPF record. Receiving servers cannot tell your mail server is allowed to send for this domain, so replies may land in spam. Add a TXT record at the domain root listing your mail provider (the include: value comes from your provider).',
      suggestion: `${domain}  TXT  "v=spf1 include:<your-mail-provider> -all"`,
    };
  }
  if (found.length > 1) {
    return {
      status: 'warn',
      record: found.join('  |  '),
      hint: 'More than one SPF record: receivers treat that as an error and may reject the mail. Merge them into a single v=spf1 record.',
      suggestion: null,
    };
  }
  const record = found[0]!;
  if (/(^|\s)\+all(\s|$)/i.test(record) || /(^|\s)\?all(\s|$)/i.test(record)) {
    return {
      status: 'warn',
      record,
      hint: 'SPF ends with +all or ?all, which lets anyone send as your domain. End it with -all (or ~all while you are still testing).',
      suggestion: `${domain}  TXT  "${record.replace(/([+?])all/i, '-all')}"`,
    };
  }
  if (!/(^|\s)[-~]all(\s|$)/i.test(record)) {
    return {
      status: 'warn',
      record,
      hint: 'SPF has no -all or ~all ending, so it does not actually restrict who may send. Add -all at the end.',
      suggestion: `${domain}  TXT  "${record} -all"`,
    };
  }
  return { status: 'pass', record, hint: 'SPF authorises your mail provider and rejects other senders.', suggestion: null };
}

export function evaluateDmarc(domain: string, records: string[][]): RecordCheck {
  const found = flat(records).filter((r) => /^v=dmarc1(\s|;|$)/i.test(r));
  if (found.length === 0) {
    return {
      status: 'missing',
      record: null,
      hint: 'No DMARC record. Gmail and Yahoo require one for bulk senders and use it to decide what happens to mail that fails SPF/DKIM. Start with p=none to collect reports, then tighten.',
      suggestion: `_dmarc.${domain}  TXT  "v=DMARC1; p=none; rua=mailto:dmarc@${domain}"`,
    };
  }
  const record = found[0]!;
  const policy = /(?:^|;)\s*p\s*=\s*(none|quarantine|reject)/i.exec(record)?.[1]?.toLowerCase();
  if (!policy || policy === 'none') {
    return {
      status: 'warn',
      record,
      hint: 'DMARC policy is p=none: failures are only reported, not blocked. Once SPF and DKIM pass for a week or two, move to p=quarantine, then p=reject.',
      suggestion: `_dmarc.${domain}  TXT  "v=DMARC1; p=quarantine; rua=mailto:dmarc@${domain}"`,
    };
  }
  return { status: 'pass', record, hint: `DMARC policy p=${policy}: mail that fails authentication is ${policy === 'reject' ? 'rejected' : 'sent to spam'}.`, suggestion: null };
}

export function evaluateDkim(domain: string, selector: string | null, records: string[][] | null): RecordCheck & { selector: string | null } {
  if (!selector) {
    return {
      status: 'unknown',
      selector: null,
      record: null,
      hint: 'DKIM is published under a selector chosen by your mail provider (for example "google", "selector1" or "resend"). Enter the selector to check the record; your provider shows it next to the DNS records it gave you.',
      suggestion: null,
    };
  }
  const found = flat(records ?? []).filter((r) => /(^|;)\s*v=dkim1/i.test(r) || /(^|;)\s*p=[a-z0-9+/=]/i.test(r));
  if (found.length === 0) {
    return {
      status: 'missing',
      selector,
      record: null,
      hint: `No DKIM record at ${selector}._domainkey.${domain}. Enable DKIM signing with your mail provider and publish the TXT (or CNAME) record it gives you; without it, replies are much more likely to be flagged as spam.`,
      suggestion: `${selector}._domainkey.${domain}  TXT  "v=DKIM1; k=rsa; p=<public key from your provider>"`,
    };
  }
  const record = found[0]!;
  const key = /(?:^|;)\s*p=([^;]*)/i.exec(record)?.[1]?.trim();
  if (!key) {
    return {
      status: 'warn',
      selector,
      record,
      hint: 'The DKIM record has an empty p= key, which means the key is revoked: signed mail will fail verification. Publish the current key from your provider.',
      suggestion: null,
    };
  }
  return { status: 'pass', selector, record, hint: 'DKIM public key is published; receivers can verify your signatures.', suggestion: null };
}
