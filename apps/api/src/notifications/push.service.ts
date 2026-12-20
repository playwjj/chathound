import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { external } from '../common/http.js';
import { invalid } from '../common/errors.js';
import { newId } from '../common/ids.js';
import { SecretBox } from '../common/secrets.js';
import { DATABASE, type Database } from '../db/database.js';

const VAPID_SETTING = 'vapid_keys';
/** Browser push services; a subscription may only point at one of these. */
// The push services' own hosts (Chrome/Edge via FCM, Firefox autopush, Safari, Windows WNS), not whole provider domains.
const PUSH_HOSTS = [/^(fcm|android)\.googleapis\.com$/, /^updates\.push\.services\.mozilla\.com$/, /^(web\.)?push\.apple\.com$/, /^[a-z0-9-]+\.notify\.windows\.com$/];

export function isPushEndpoint(endpoint: string): boolean {
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && !u.username && !u.password && (u.port === '' || u.port === '443') && PUSH_HOSTS.some((h) => h.test(u.hostname));
  } catch {
    return false;
  }
}

export interface PushPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

/** Web push to agents' devices (VAPID keys generated once, the private key stored encrypted). */
@Injectable()
export class PushService {
  private readonly logger = new Logger('Push');
  private keys: Promise<{ publicKey: string; privateKey: string }> | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly box: SecretBox,
  ) {}

  vapid() {
    this.keys ??= this.loadKeys().catch((e) => {
      this.keys = null;
      throw e;
    });
    return this.keys;
  }

  private async loadKeys() {
    const row = await this.db.selectFrom('app_settings').select('value').where('name', '=', VAPID_SETTING).executeTakeFirst();
    if (row) return JSON.parse(this.box.decrypt(row.value)) as { publicKey: string; privateKey: string };
    const keys = webpush.generateVAPIDKeys();
    await this.db
      .insertInto('app_settings')
      .values({ name: VAPID_SETTING, value: this.box.encrypt(JSON.stringify(keys)), updated_at: new Date() })
      .onDuplicateKeyUpdate({ name: VAPID_SETTING })
      .execute();
    // Another instance may have won the race: read back what is stored.
    const stored = await this.db.selectFrom('app_settings').select('value').where('name', '=', VAPID_SETTING).executeTakeFirstOrThrow();
    return JSON.parse(this.box.decrypt(stored.value)) as { publicKey: string; privateKey: string };
  }

  async subscribe(userId: string, sub: { endpoint: string; keys: { p256dh: string; auth: string } }, userAgent?: string) {
    if (!isPushEndpoint(sub.endpoint)) throw invalid('Not a browser push service address');
    const hash = createHash('sha256').update(sub.endpoint).digest('hex');
    const now = new Date();
    await this.db
      .insertInto('push_subscriptions')
      .values({ id: newId(), user_id: userId, endpoint: sub.endpoint, endpoint_hash: hash, p256dh: sub.keys.p256dh, auth: sub.keys.auth, user_agent: userAgent?.slice(0, 255) ?? null, created_at: now, last_used_at: null })
      .onDuplicateKeyUpdate({ user_id: userId, p256dh: sub.keys.p256dh, auth: sub.keys.auth, user_agent: userAgent?.slice(0, 255) ?? null })
      .execute();
    return { subscribed: true };
  }

  async unsubscribe(userId: string, endpoint: string) {
    const hash = createHash('sha256').update(endpoint).digest('hex');
    await this.db.deleteFrom('push_subscriptions').where('user_id', '=', userId).where('endpoint_hash', '=', hash).execute();
    return { subscribed: false };
  }

  async count(userId: string) {
    return Number((await this.db.selectFrom('push_subscriptions').select((eb) => eb.fn.countAll().as('n')).where('user_id', '=', userId).executeTakeFirstOrThrow()).n);
  }

  /** Sends to every device of this agent; gone subscriptions (404/410) are removed. Never throws. */
  async send(userId: string, payload: PushPayload) {
    const subs = await this.db.selectFrom('push_subscriptions').selectAll().where('user_id', '=', userId).execute();
    if (!subs.length) return 0;
    const keys = await this.vapid();
    const subject = this.config.publicUrl.startsWith('https://') ? this.config.publicUrl : 'mailto:push@chathound.invalid';
    let sent = 0;
    for (const s of subs) {
      if (!isPushEndpoint(s.endpoint)) {
        await this.db.deleteFrom('push_subscriptions').where('id', '=', s.id).execute();
        continue;
      }
      try {
        const req = webpush.generateRequestDetails({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), {
          vapidDetails: { subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
          TTL: 3600,
          urgency: 'high',
          ...(payload.tag && { topic: payload.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) }),
        });
        const res = await external.fetch(req.endpoint, { method: req.method, headers: req.headers as Record<string, string>, body: req.body ?? undefined, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
        if (res.status === 404 || res.status === 410) await this.db.deleteFrom('push_subscriptions').where('id', '=', s.id).execute();
        else if (res.ok) {
          sent++;
          await this.db.updateTable('push_subscriptions').set({ last_used_at: new Date() }).where('id', '=', s.id).execute();
        } else this.logger.warn(`Push service answered ${res.status}`);
      } catch (e) {
        this.logger.warn(`Push failed: ${e instanceof Error ? e.message : e}`);
      }
    }
    return sent;
  }
}
