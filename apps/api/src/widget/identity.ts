import { createHmac, timingSafeEqual } from 'node:crypto';

/** Longest validity a store page may give a signed identity (anti-replay window). */
export const MAX_IDENTITY_TTL_SECONDS = 31 * 86400;

/**
 * Signed identity from the store page: HMAC-SHA256 over "<email>:<expires>"
 * with the widget channel's identity secret, hex. `email` is lowercased and
 * trimmed; `expires` is a Unix time in seconds.
 *
 *   Shopify (Liquid): {{ customer.email | downcase | append: ':' | append: expires | hmac_sha256: secret }}
 *   PHP:              hash_hmac('sha256', strtolower(trim($email)) . ':' . $expires, $secret)
 */
export function identityHash(secret: string, email: string, expires: number): string {
  return createHmac('sha256', secret).update(`${email.trim().toLowerCase()}:${expires}`).digest('hex');
}

export type IdentityCheck = 'ok' | 'bad_signature' | 'expired' | 'too_far';

export function checkIdentity(secret: string, email: string, expires: number, hash: string, now = Date.now()): IdentityCheck {
  const nowS = Math.floor(now / 1000);
  if (!Number.isInteger(expires) || expires <= nowS) return 'expired';
  if (expires > nowS + MAX_IDENTITY_TTL_SECONDS) return 'too_far';
  const expected = Buffer.from(identityHash(secret, email, expires), 'hex');
  const given = /^[0-9a-f]{64}$/i.test(hash) ? Buffer.from(hash.toLowerCase(), 'hex') : Buffer.alloc(0);
  return given.length === expected.length && timingSafeEqual(given, expected) ? 'ok' : 'bad_signature';
}
