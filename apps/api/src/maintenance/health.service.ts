import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { DATABASE, type Database } from '../db/database.js';
import { parseJson } from '../common/json.js';
import { WILDCARD } from '../auth/permissions.js';
import { EmailService } from '../email/email.service.js';

export interface HealthIssue {
  /** Stable key: one alert per key per day. */
  key: string;
  severity: 'error' | 'warning';
  area: 'email' | 'imap' | 'store' | 'ai' | 'budget' | 'jobs';
  storeId: string | null;
  title: string;
  detail: string | null;
  count: number;
  since: Date | null;
  /** Console page where it is fixed. */
  link: string;
}

const DAY = 86400_000;
const ALERT_EVERY_MS = DAY;

/**
 * Things that fail quietly in a self-hosted helpdesk: replies that cannot be
 * sent, store/IMAP connections that broke, a model key that stopped working,
 * an AI budget running out, background jobs that keep failing. Shown in the
 * console and emailed to administrators (once a day per problem).
 */
@Injectable()
export class HealthService {
  private readonly logger = new Logger('Health');
  /** Budget usage per store, provided by the AI module (kept loosely coupled). */
  budgetProbe: ((storeId: string) => Promise<{ budget: number; spent: number } | null>) | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly email: EmailService,
  ) {}

  async issues(now = new Date()): Promise<HealthIssue[]> {
    const out: HealthIssue[] = [];
    const since = new Date(now.getTime() - DAY);

    // Replies that could not be delivered by email.
    const failed = await this.db
      .selectFrom('messages')
      .innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
      .innerJoin('channels', 'channels.id', 'conversations.channel_id')
      .select(['channels.id', 'channels.name', 'channels.store_id', (eb) => eb.fn.countAll<number>().as('n'), (eb) => eb.fn.min('messages.created_at').as('first'), (eb) => eb.fn.max('messages.error').as('err')])
      .where('messages.direction', '=', 'out')
      .where('messages.status', '=', 'failed')
      .where('messages.updated_at', '>=', since)
      .groupBy(['channels.id', 'channels.name', 'channels.store_id'])
      .execute();
    for (const f of failed) {
      out.push({
        key: `email:${f.id}`,
        severity: 'error',
        area: 'email',
        storeId: f.store_id,
        title: `Replies could not be sent from "${f.name}"`,
        detail: f.err as string | null,
        count: Number(f.n),
        since: f.first as Date,
        link: '/settings/channels',
      });
    }

    // IMAP polling errors.
    const imap = await this.db.selectFrom('channels').select(['id', 'name', 'store_id', 'imap_error', 'imap_last_poll_at']).where('is_active', '=', 1).where('imap_error', 'is not', null).execute();
    for (const c of imap) {
      out.push({ key: `imap:${c.id}`, severity: 'error', area: 'imap', storeId: c.store_id, title: `Mail cannot be fetched for "${c.name}" (IMAP)`, detail: c.imap_error, count: 1, since: c.imap_last_poll_at, link: '/settings/channels' });
    }

    // Store connections.
    const conns = await this.db.selectFrom('commerce_connections').select(['id', 'name', 'store_id', 'last_error', 'updated_at']).where('status', '=', 'active').where('last_error', 'is not', null).execute();
    for (const c of conns) {
      const warning = c.last_error!.startsWith('Warning: ');
      out.push({
        key: `store:${c.id}${warning ? ':warn' : ''}`,
        severity: warning ? 'warning' : 'error',
        area: 'store',
        storeId: c.store_id,
        title: warning ? `Store connection "${c.name}" works with limits` : `Store connection "${c.name}" is failing`,
        detail: c.last_error!.replace(/^Warning: /, ''),
        count: 1,
        since: c.updated_at,
        link: '/settings/commerce',
      });
    }

    // Model provider errors (bad key, quota, outage): 3+ in the last hour.
    const aiErr = await this.db
      .selectFrom('ai_runs')
      .select(['store_id', (eb) => eb.fn.countAll<number>().as('n'), (eb) => eb.fn.min('created_at').as('first'), (eb) => eb.fn.max('error').as('err')])
      .where('disposition', '=', 'error')
      .where('created_at', '>=', new Date(now.getTime() - 3600_000))
      .groupBy('store_id')
      .execute();
    for (const a of aiErr) {
      if (Number(a.n) < 3) continue;
      out.push({ key: `ai:${a.store_id}`, severity: 'error', area: 'ai', storeId: a.store_id, title: 'AI calls are failing', detail: a.err as string | null, count: Number(a.n), since: a.first as Date, link: '/settings/ai' });
    }

    // AI budget.
    if (this.budgetProbe) {
      const stores = await this.db.selectFrom('stores').select(['id', 'name']).where('archived_at', 'is', null).execute();
      for (const s of stores) {
        const b = await this.budgetProbe(s.id);
        if (!b || b.budget <= 0) continue;
        const pct = b.spent / b.budget;
        if (pct >= 1) out.push({ key: `budget:${s.id}:100`, severity: 'error', area: 'budget', storeId: s.id, title: `AI budget of "${s.name}" is used up: AI is paused until next month`, detail: `$${b.spent.toFixed(2)} of $${b.budget.toFixed(2)}`, count: 1, since: null, link: '/settings/ai' });
        else if (pct >= 0.8) out.push({ key: `budget:${s.id}:80`, severity: 'warning', area: 'budget', storeId: s.id, title: `AI budget of "${s.name}" is ${Math.floor(pct * 100)}% used`, detail: `$${b.spent.toFixed(2)} of $${b.budget.toFixed(2)}`, count: 1, since: null, link: '/settings/ai' });
      }
    }

    // Other background work that keeps failing (email sending is reported above).
    const jobs = await this.db
      .selectFrom('jobs')
      .select(['type', (eb) => eb.fn.countAll<number>().as('n'), (eb) => eb.fn.min('finished_at').as('first'), (eb) => eb.fn.max('error').as('err')])
      .where('status', '=', 'failed')
      .where('finished_at', '>=', since)
      .where('type', 'not in', ['email.send', 'email.imap_poll'])
      .groupBy('type')
      .execute();
    for (const j of jobs) {
      out.push({ key: `jobs:${j.type}`, severity: Number(j.n) >= 5 ? 'error' : 'warning', area: 'jobs', storeId: null, title: `Background task "${j.type}" failed ${j.n} time(s) today`, detail: j.err as string | null, count: Number(j.n), since: j.first as Date, link: '/settings/health' });
    }
    return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
  }

  /** Scheduler: email administrators about problems not reported in the last 24 hours. */
  async alert(now = new Date()) {
    const issues = await this.issues(now);
    if (!issues.length) return { sent: 0 };
    const stateRow = await this.db.selectFrom('app_settings').select('value').where('name', '=', 'health_alerts').executeTakeFirst();
    const state = parseJson<Record<string, number>>(stateRow?.value, {});
    const fresh = issues.filter((i) => !state[i.key] || now.getTime() - state[i.key]! > ALERT_EVERY_MS);
    if (!fresh.length) return { sent: 0 };
    const recipients = await this.admins();
    if (!recipients.length) return { sent: 0, reason: 'no administrator has an email address' };
    // Any store with a working email channel can carry the alert.
    const stores = await this.db.selectFrom('channels').select('store_id').where('kind', '=', 'email').where('is_active', '=', 1).groupBy('store_id').execute();
    const text = [
      `ChatHound found ${fresh.length} problem(s) that need attention:`,
      '',
      ...fresh.map((i) => `• [${i.severity.toUpperCase()}] ${i.title}${i.detail ? `\n  ${i.detail.slice(0, 300)}` : ''}\n  ${this.cfg.publicUrl}${i.link}`),
      '',
      `All current problems: ${this.cfg.publicUrl}/settings/health`,
      'You get this at most once a day per problem.',
    ].join('\n');
    let sent = 0;
    for (const to of recipients) {
      for (const s of stores) {
        try {
          if (await this.email.sendFromStore(s.store_id, to, `[ChatHound] ${fresh.length} problem(s) need attention`, text, `health${now.getTime()}`)) {
            sent++;
            break;
          }
        } catch (e) {
          this.logger.warn(`Alert via store ${s.store_id} failed: ${e instanceof Error ? e.message : e}`);
        }
      }
    }
    // Remember only when something went out; otherwise retry next round (the console banner shows it meanwhile).
    if (sent) {
      for (const i of fresh) state[i.key] = now.getTime();
      for (const k of Object.keys(state)) if (now.getTime() - state[k]! > 7 * DAY) delete state[k];
      await this.db
        .insertInto('app_settings')
        .values({ name: 'health_alerts', value: JSON.stringify(state), updated_at: now })
        .onDuplicateKeyUpdate({ value: JSON.stringify(state), updated_at: now })
        .execute();
    }
    return { sent, issues: fresh.length };
  }

  private async admins(): Promise<string[]> {
    const rows = await this.db
      .selectFrom('users')
      .innerJoin('user_roles', 'user_roles.user_id', 'users.id')
      .innerJoin('roles', 'roles.id', 'user_roles.role_id')
      .select(['users.email', 'roles.permissions'])
      .where('users.is_active', '=', 1)
      .where('users.email', 'is not', null)
      .execute();
    return [...new Set(rows.filter((r) => parseJson<string[]>(r.permissions, []).some((p) => p === WILDCARD || p === 'stores.manage')).map((r) => r.email!))];
  }

  /** Small summary for the console banner. */
  async summary() {
    const issues = await this.issues();
    return { errors: issues.filter((i) => i.severity === 'error').length, warnings: issues.filter((i) => i.severity === 'warning').length };
  }
}

