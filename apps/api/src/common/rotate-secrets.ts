import type { Database } from '../db/database.js';
import { SecretBox } from './secrets.js';

export interface RotationResult {
  /** Re-encrypted values per place. */
  rotated: Record<string, number>;
  /** Already readable with the new key (an earlier, interrupted run). */
  alreadyNew: number;
}

/**
 * Re-encrypts every stored credential from the old SECRET_KEY to the new one,
 * in one transaction: model keys, store connection credentials, channel
 * secrets (SMTP/IMAP), webhook signing secrets, authenticator secrets.
 * A value neither key opens stops the run and changes nothing.
 */
export async function rotateSecrets(db: Database, oldKey: string, newKey: string, opts: { dryRun?: boolean } = {}): Promise<RotationResult> {
  if (!oldKey || !newKey) throw new Error('Both the old and the new SECRET_KEY are needed');
  if (oldKey === newKey) throw new Error('The new SECRET_KEY is the same as the old one');
  const from = new SecretBox(oldKey);
  const to = new SecretBox(newKey);
  const rotated: Record<string, number> = {};
  let alreadyNew = 0;
  const swap = (place: string, box: string, where: string): string => {
    try {
      const plain = from.decrypt(box);
      rotated[place] = (rotated[place] ?? 0) + 1;
      return to.encrypt(plain);
    } catch {
      try {
        to.decrypt(box);
        alreadyNew++;
        return box;
      } catch {
        throw new Error(`${where}: neither the old nor the new SECRET_KEY opens it. Nothing was changed.`);
      }
    }
  };

  await db.transaction().execute(async (tx) => {
    for (const u of await tx.selectFrom('users').select(['id', 'username', 'totp_secret', 'totp_pending_secret']).execute()) {
      const set: { totp_secret?: string; totp_pending_secret?: string } = {};
      if (u.totp_secret) set.totp_secret = swap('authenticators', u.totp_secret, `User ${u.username} authenticator`);
      if (u.totp_pending_secret) set.totp_pending_secret = swap('authenticators', u.totp_pending_secret, `User ${u.username} pending authenticator`);
      if (Object.keys(set).length && !opts.dryRun) await tx.updateTable('users').set(set).where('id', '=', u.id).execute();
    }
    for (const c of await tx.selectFrom('commerce_connections').select(['id', 'name', 'credentials']).execute()) {
      if (!c.credentials) continue;
      const v = swap('storeConnections', c.credentials, `Store connection ${c.name}`);
      if (!opts.dryRun) await tx.updateTable('commerce_connections').set({ credentials: v }).where('id', '=', c.id).execute();
    }
    for (const c of await tx.selectFrom('channels').select(['id', 'name', 'secrets']).execute()) {
      if (!c.secrets) continue;
      const v = swap('channels', c.secrets, `Channel ${c.name}`);
      if (!opts.dryRun) await tx.updateTable('channels').set({ secrets: v }).where('id', '=', c.id).execute();
    }
    for (const w of await tx.selectFrom('webhooks').select(['id', 'url', 'secret']).execute()) {
      const v = swap('webhooks', w.secret, `Webhook ${w.url}`);
      if (!opts.dryRun) await tx.updateTable('webhooks').set({ secret: v }).where('id', '=', w.id).execute();
    }
    for (const s of await tx.selectFrom('stores').select(['id', 'name', 'shipment_tracking']).where('shipment_tracking', 'is not', null).execute()) {
      const v = swap('shipmentTracking', s.shipment_tracking!, `Store ${s.name} shipment tracking key`);
      if (!opts.dryRun) await tx.updateTable('stores').set({ shipment_tracking: v }).where('id', '=', s.id).execute();
    }
    for (const a of await tx.selectFrom('app_settings').select(['name', 'value']).where('name', '=', 'vapid_keys').execute()) {
      const v = swap('pushKeys', a.value, 'Push (VAPID) keys');
      if (!opts.dryRun) await tx.updateTable('app_settings').set({ value: v }).where('name', '=', a.name).execute();
    }
    for (const s of await tx.selectFrom('stores').select(['id', 'name', 'ai_settings']).execute()) {
      if (!s.ai_settings) continue;
      const settings = (typeof s.ai_settings === 'string' ? JSON.parse(s.ai_settings) : s.ai_settings) as Record<string, { apiKey?: string | null } | null>;
      let changed = false;
      for (const slot of ['main', 'fast', 'embedding']) {
        const e = settings[slot];
        if (e?.apiKey) {
          e.apiKey = swap('modelKeys', e.apiKey, `Store ${s.name} ${slot} model key`);
          changed = true;
        }
      }
      if (changed && !opts.dryRun) await tx.updateTable('stores').set({ ai_settings: JSON.stringify(settings) }).where('id', '=', s.id).execute();
    }
  });
  return { rotated, alreadyNew };
}
