import { Inject, Injectable } from '@nestjs/common';
import { normaliseGreetingRules, type GreetingRule } from '../widget/greeting-rules.js';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { DATABASE, type Database } from '../db/database.js';
import type { Selectable } from 'kysely';
import type { ChannelRow, StoresTable } from '../db/schema.js';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { newId, randomToken, sha256 } from '../common/ids.js';
import { parseJson } from '../common/json.js';
import { toBool } from '../common/pagination.js';
import { maskSecret, SecretBox } from '../common/secrets.js';
import { DEFAULT_AUTO_REPLY, validTimeZone, type AutoReplySettings, type BusinessHours } from './business-hours.js';

export type ChannelKind = 'email' | 'widget';

export interface EmailChannelSettings {
  /** The support address customers write to (forwarded into ChatHound). */
  address: string;
  fromName: string;
  signature: string;
  /** Outbound transport. */
  smtp: { host: string; port: number; secure: boolean; username: string } | null;
  /** Optional: fetch mail from this mailbox (password in secrets.imapPassword). Forwarding is the main path. */
  imap: { host: string; port: number; secure: boolean; username: string; mailbox: string } | null;
}

export interface WidgetChannelSettings {
  color: string;
  position: 'right' | 'left';
  greeting: string;
  /** Where the widget may be embedded (origins); empty = anywhere. */
  allowedOrigins: string[];
  /** Ask for an email before chatting. */
  requireEmail: boolean;
  /** Outside business hours: collect a message + email instead of live chat. */
  offlineMode: 'message' | 'hide';
  /** Offer the "Return or exchange" form in the widget. */
  returnRequests: boolean;
  /** Suggest published help articles before (and while) the visitor writes. */
  articleSuggestions: boolean;
  /** Different greetings on matching pages (first match wins; evaluated in the widget). */
  greetingRules: GreetingRule[];
}

export const DEFAULT_EMAIL_SETTINGS: EmailChannelSettings = { address: '', fromName: '', signature: '', smtp: null, imap: null };
export const DEFAULT_WIDGET_SETTINGS: WidgetChannelSettings = {
  color: '#4f46e5',
  position: 'right',
  greeting: 'Hi! How can we help you today?',
  allowedOrigins: [],
  requireEmail: false,
  offlineMode: 'message',
  returnRequests: true,
  articleSuggestions: true,
  greetingRules: [],
};

export function storeView(s: Selectable<StoresTable>) {
  return {
    id: s.id,
    name: s.name,
    timezone: s.timezone,
    defaultLanguage: s.default_language,
    businessHours: parseJson<BusinessHours>(s.business_hours, { enabled: false, days: {} }),
    autoReply: { ...DEFAULT_AUTO_REPLY, ...parseJson<Partial<AutoReplySettings>>(s.auto_reply, {}) },
    archived: !!s.archived_at,
    createdAt: s.created_at,
    updatedAt: s.updated_at,
  };
}

@Injectable()
export class StoresService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly box: SecretBox,
    private readonly audit: AuditService,
  ) {}

  async list(storeIds?: string[] | null) {
    let q = this.db.selectFrom('stores').selectAll().where('archived_at', 'is', null).orderBy('created_at');
    if (storeIds) q = q.where('id', 'in', storeIds.length ? storeIds : ['-']);
    const rows = await q.execute();
    return rows.map(storeView);
  }

  async getRow(id: string) {
    const s = await this.db.selectFrom('stores').selectAll().where('id', '=', id).executeTakeFirst();
    if (!s) throw notFound('Store');
    return s;
  }

  async get(id: string) {
    return storeView(await this.getRow(id));
  }

  async create(actor: Actor, dto: { name: string; timezone?: string; defaultLanguage?: string }) {
    if (dto.timezone && !validTimeZone(dto.timezone)) throw invalid('Unknown time zone');
    const id = newId();
    const now = new Date();
    await this.db
      .insertInto('stores')
      .values({
        id,
        name: dto.name,
        timezone: dto.timezone ?? 'UTC',
        default_language: dto.defaultLanguage ?? 'en',
        business_hours: null,
        auto_reply: null,
        ai_settings: null,
        archived_at: null,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await this.audit.record(actor, { action: 'store.created', entityType: 'store', entityId: id, changes: dto });
    return this.get(id);
  }

  async update(
    actor: Actor,
    id: string,
    dto: { name?: string; timezone?: string; defaultLanguage?: string; businessHours?: BusinessHours; autoReply?: AutoReplySettings },
  ) {
    await this.getRow(id);
    if (dto.timezone && !validTimeZone(dto.timezone)) throw invalid('Unknown time zone');
    if (dto.businessHours) {
      for (const [day, windows] of Object.entries(dto.businessHours.days ?? {})) {
        if (!/^[0-6]$/.test(day)) throw invalid('Business hours days are 0 (Sunday) to 6');
        for (const w of windows) {
          if (!/^\d{2}:\d{2}$/.test(w.start) || !/^\d{2}:\d{2}$/.test(w.end)) throw invalid('Times are HH:MM');
        }
      }
    }
    if (dto.autoReply?.sla) {
      const sla = dto.autoReply.sla;
      if (!Number.isFinite(sla.minutes) || sla.minutes < 1 || sla.minutes > 10_080) throw invalid('SLA minutes are 1 to 10080');
      if (sla.priority && !['high', 'urgent'].includes(sla.priority)) throw invalid('SLA priority is high or urgent');
      if (sla.assignTo && !(await this.db.selectFrom('users').select('id').where('id', '=', sla.assignTo).executeTakeFirst())) throw invalid('Unknown agent for SLA escalation');
    }
    await this.db
      .updateTable('stores')
      .set({
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.timezone !== undefined && { timezone: dto.timezone }),
        ...(dto.defaultLanguage !== undefined && { default_language: dto.defaultLanguage }),
        ...(dto.businessHours !== undefined && { business_hours: JSON.stringify(dto.businessHours) }),
        ...(dto.autoReply !== undefined && { auto_reply: JSON.stringify(dto.autoReply) }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    await this.audit.record(actor, { action: 'store.updated', entityType: 'store', entityId: id, changes: dto });
    return this.get(id);
  }

  async archive(actor: Actor, id: string) {
    await this.getRow(id);
    await this.db.updateTable('stores').set({ archived_at: new Date(), updated_at: new Date() }).where('id', '=', id).execute();
    await this.audit.record(actor, { action: 'store.archived', entityType: 'store', entityId: id });
  }

  // ---------- channels ----------
  channelView(c: ChannelRow) {
    const settings = parseJson<Record<string, unknown>>(c.settings, {});
    const secrets = c.secrets ? parseJson<Record<string, string>>(this.box.decrypt(c.secrets), {}) : {};
    const base = `${this.cfg.publicUrl}`;
    return {
      id: c.id,
      storeId: c.store_id,
      kind: c.kind as ChannelKind,
      name: c.name,
      isActive: toBool(c.is_active),
      publicKey: c.public_key,
      settings,
      secrets: Object.fromEntries(Object.entries(secrets).map(([k, v]) => [k, maskSecret(v)])),
      ...(c.kind === 'email' && {
        inbound: {
          /** POST raw RFC 822 messages here (forwarding worker / mail service route). */
          url: `${base}/v1/inbound/email/${c.public_key}`,
          authorization: 'Bearer <inbound secret>',
        },
      }),
      ...(c.kind === 'email' && {
        imapStatus: settings.imap ? { lastPollAt: c.imap_last_poll_at, error: c.imap_error } : null,
      }),
      ...(c.kind === 'widget' && {
        snippet: `<script src="${base}/widget/widget.js" data-channel="${c.public_key}" async></script>`,
      }),
      createdAt: c.created_at,
    };
  }

  async listChannels(storeId?: string, storeIds?: string[]) {
    let q = this.db.selectFrom('channels').selectAll().orderBy('created_at');
    if (storeId) q = q.where('store_id', '=', storeId);
    if (storeIds) q = q.where('store_id', 'in', storeIds.length ? storeIds : ['-']);
    return (await q.execute()).map((c) => this.channelView(c));
  }

  async channelRow(id: string) {
    const c = await this.db.selectFrom('channels').selectAll().where('id', '=', id).executeTakeFirst();
    if (!c) throw notFound('Channel');
    return c;
  }

  channelSecrets(c: ChannelRow): Record<string, string> {
    return c.secrets ? parseJson<Record<string, string>>(this.box.decrypt(c.secrets), {}) : {};
  }

  private normaliseSettings(kind: ChannelKind, input: Record<string, unknown> | undefined, current: Record<string, unknown> = {}) {
    const defaults: Record<string, unknown> = kind === 'email' ? { ...DEFAULT_EMAIL_SETTINGS } : { ...DEFAULT_WIDGET_SETTINGS };
    const merged = { ...defaults, ...current, ...(input ?? {}) } as Record<string, unknown>;
    // Keep only known keys.
    const out = Object.fromEntries(Object.keys(defaults).map((k) => [k, merged[k]]));
    if (kind === 'email') {
      const s = out as unknown as EmailChannelSettings;
      if (s.address && !/^[^@\s]+@[^@\s]+$/.test(s.address)) throw invalid('Support address is not an email address');
      if (s.smtp && (!s.smtp.host || !s.smtp.port)) throw invalid('SMTP needs a host and a port');
      if (s.imap && (!s.imap.host || !s.imap.port || !s.imap.username)) throw invalid('IMAP needs a host, a port and a username');
      if (s.imap) s.imap.mailbox ||= 'INBOX';
    } else {
      const s = out as unknown as WidgetChannelSettings;
      if (!/^#[0-9a-fA-F]{6}$/.test(String(s.color))) throw invalid('Color is #RRGGBB');
      if (!['left', 'right'].includes(s.position)) throw invalid('Position is left or right');
      if (!Array.isArray(s.allowedOrigins)) throw invalid('allowedOrigins is a list');
      s.allowedOrigins = s.allowedOrigins.map((o) => String(o).replace(/\/+$/, ''));
      try {
        s.greetingRules = normaliseGreetingRules(s.greetingRules);
      } catch (e) {
        throw invalid((e as Error).message);
      }
    }
    return out;
  }

  /** Returns the channel and, for email channels, the inbound secret (shown once). */
  async createChannel(
    actor: Actor,
    storeId: string,
    dto: { kind: ChannelKind; name: string; settings?: Record<string, unknown>; secrets?: Record<string, string> },
  ) {
    await this.getRow(storeId);
    const id = newId();
    const now = new Date();
    const inboundSecret = dto.kind === 'email' ? randomToken(24) : null;
    await this.db
      .insertInto('channels')
      .values({
        id,
        store_id: storeId,
        kind: dto.kind,
        name: dto.name,
        public_key: (dto.kind === 'email' ? 'em_' : 'wg_') + randomToken(12),
        inbound_secret_hash: inboundSecret ? sha256(inboundSecret) : null,
        settings: JSON.stringify(this.normaliseSettings(dto.kind, dto.settings)),
        secrets: dto.secrets && Object.keys(dto.secrets).length ? this.box.encrypt(JSON.stringify(dto.secrets)) : null,
        is_active: 1,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await this.audit.record(actor, { action: 'channel.created', entityType: 'channel', entityId: id, changes: { kind: dto.kind, name: dto.name } });
    return { ...this.channelView(await this.channelRow(id)), ...(inboundSecret && { inboundSecret }) };
  }

  async updateChannel(
    actor: Actor,
    id: string,
    dto: { name?: string; isActive?: boolean; settings?: Record<string, unknown>; secrets?: Record<string, string | null> },
  ) {
    const c = await this.channelRow(id);
    const current = parseJson<Record<string, unknown>>(c.settings, {});
    let secrets = this.channelSecrets(c);
    if (dto.secrets) {
      secrets = { ...secrets };
      for (const [k, v] of Object.entries(dto.secrets)) {
        if (v === null || v === '') delete secrets[k];
        else secrets[k] = v;
      }
    }
    await this.db
      .updateTable('channels')
      .set({
        ...(dto.name !== undefined && { name: dto.name }),
        ...(dto.isActive !== undefined && { is_active: dto.isActive ? 1 : 0 }),
        ...(dto.settings && { settings: JSON.stringify(this.normaliseSettings(c.kind as ChannelKind, dto.settings, current)) }),
        ...(dto.secrets && { secrets: Object.keys(secrets).length ? this.box.encrypt(JSON.stringify(secrets)) : null }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    await this.audit.record(actor, {
      action: 'channel.updated',
      entityType: 'channel',
      entityId: id,
      changes: { ...dto, secrets: dto.secrets ? Object.keys(dto.secrets) : undefined },
    });
    return this.channelView(await this.channelRow(id));
  }

  /** New inbound secret for an email channel (the old one stops working). */
  /** Widget channels: new secret for signed visitor identities (old signatures stop working at once). Shown once. */
  async rotateIdentitySecret(actor: Actor, id: string) {
    const c = await this.channelRow(id);
    if (c.kind !== 'widget') throw invalid('Only chat widget channels have an identity secret');
    const secret = randomToken(32);
    const secrets = c.secrets ? parseJson<Record<string, string>>(this.box.decrypt(c.secrets), {}) : {};
    secrets.identitySecret = secret;
    await this.db.updateTable('channels').set({ secrets: this.box.encrypt(JSON.stringify(secrets)), updated_at: new Date() }).where('id', '=', id).execute();
    await this.audit.record(actor, { action: 'channel.identity_secret_rotated', entityType: 'channel', entityId: id });
    return { identitySecret: secret };
  }

  /** The identity secret of a widget channel, or null when verification is not set up. */
  identitySecret(c: ChannelRow): string | null {
    if (!c.secrets) return null;
    return parseJson<Record<string, string>>(this.box.decrypt(c.secrets), {}).identitySecret ?? null;
  }

  async rotateInboundSecret(actor: Actor, id: string) {
    const c = await this.channelRow(id);
    if (c.kind !== 'email') throw invalid('Only email channels have an inbound secret');
    const secret = randomToken(24);
    await this.db.updateTable('channels').set({ inbound_secret_hash: sha256(secret), updated_at: new Date() }).where('id', '=', id).execute();
    await this.audit.record(actor, { action: 'channel.inbound_secret_rotated', entityType: 'channel', entityId: id });
    return { inboundSecret: secret };
  }
}
