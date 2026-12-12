import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { invalid } from '../common/errors.js';
import { parseJson } from '../common/json.js';

export type TwoFactorPolicy = 'off' | 'optional' | 'required';

/** How long data is kept; null = forever. Applied once a day. */
export interface RetentionPolicy {
  /** Delete resolved conversations (messages, attachments, AI runs) this many days after their last message. */
  conversationsDays: number | null;
  /** Clear AI run details (prompt context, tool calls, outputs) after this many days; tokens and cost stay. */
  aiDetailsDays: number | null;
  /** Delete audit log entries older than this. */
  auditDays: number | null;
}

export interface SystemSettings {
  /** off: nobody uses it; optional: each agent decides; required: everyone must set it up. */
  twoFactor: TwoFactorPolicy;
  retention: RetentionPolicy;
}

const DEFAULTS: SystemSettings = { twoFactor: 'optional', retention: { conversationsDays: null, aiDetailsDays: null, auditDays: null } };
const RETENTION_MIN = { conversationsDays: 30, aiDetailsDays: 7, auditDays: 90 } as const;

/** Deployment-wide settings (not per store). Cached briefly: read on every request. */
@Injectable()
export class SettingsService {
  private cache: { at: number; value: SystemSettings } | null = null;

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  async get(): Promise<SystemSettings> {
    if (this.cache && Date.now() - this.cache.at < 5000) return this.cache.value;
    const rows = await this.db.selectFrom('app_settings').selectAll().execute();
    const value = { ...DEFAULTS, retention: { ...DEFAULTS.retention } };
    for (const r of rows) if (r.name in value) (value as unknown as Record<string, unknown>)[r.name] = parseJson(r.value, (DEFAULTS as unknown as Record<string, unknown>)[r.name]);
    this.cache = { at: Date.now(), value };
    return value;
  }

  async update(actor: Actor, input: Partial<Omit<SystemSettings, 'retention'>> & { retention?: Partial<RetentionPolicy> }) {
    let patch = input as Partial<SystemSettings>;
    if (patch.twoFactor !== undefined && !['off', 'optional', 'required'].includes(patch.twoFactor)) throw invalid('twoFactor is off, optional or required');
    if (patch.twoFactor === 'required') {
      // Requiring it before having it would lock the administrator out of everything but the setup page.
      const me = actor.kind === 'user' ? await this.db.selectFrom('users').select('totp_secret').where('id', '=', actor.id).executeTakeFirst() : null;
      if (actor.kind === 'user' && !me?.totp_secret) throw invalid('Set up two-factor sign-in for yourself before requiring it for everyone');
    }
    if (patch.retention !== undefined) {
      const current = (await this.get()).retention;
      const next = { ...current };
      for (const k of Object.keys(RETENTION_MIN) as Array<keyof RetentionPolicy>) {
        const v = (patch.retention as Partial<RetentionPolicy>)[k];
        if (v === undefined) continue;
        if (v !== null && (!Number.isInteger(v) || v < RETENTION_MIN[k] || v > 36500)) throw invalid(`${k} must be empty (keep forever) or at least ${RETENTION_MIN[k]} days`);
        next[k] = v;
      }
      patch = { ...patch, retention: next };
    }
    const now = new Date();
    for (const [name, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      await this.db.insertInto('app_settings').values({ name, value: JSON.stringify(v), updated_at: now }).onDuplicateKeyUpdate({ value: JSON.stringify(v), updated_at: now }).execute();
    }
    this.cache = null;
    await this.audit.record(actor, { action: 'settings.updated', entityType: 'settings', changes: patch });
    return this.get();
  }
}
