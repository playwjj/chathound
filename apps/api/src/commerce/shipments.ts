import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Actor } from '../auth/actor.js';
import { AuditService } from '../audit/audit.service.js';
import { invalid } from '../common/errors.js';
import { external } from '../common/http.js';
import { parseJson } from '../common/json.js';
import { isMaskedSecret, maskSecret, SecretBox } from '../common/secrets.js';
import { DATABASE, type Database } from '../db/database.js';
import { detectCarrier } from './tracking.js';

export const SHIPMENT_PROVIDERS = ['17track', 'aftership'] as const;
export type ShipmentProvider = (typeof SHIPMENT_PROVIDERS)[number];

export type ShipmentState = 'pending' | 'info_received' | 'in_transit' | 'out_for_delivery' | 'available_for_pickup' | 'failed_attempt' | 'delivered' | 'exception' | 'expired' | 'unknown';

export interface ShipmentStatus {
  number: string;
  provider: ShipmentProvider;
  state: ShipmentState;
  /** The carrier's latest scan, as the tracking service reports it. */
  lastEvent: { time: string | null; description: string | null; location: string | null } | null;
  estimatedDelivery: string | null;
  checkedAt: string;
}

/** Cached answers are reused for an hour; failed lookups are retried after ten minutes. */
const TTL_MS = 3600_000;
const ERROR_TTL_MS = 600_000;

/** Our carrier codes (tracking.ts) to AfterShip courier slugs; unknown carriers are auto-detected. */
const AFTERSHIP_SLUGS: Record<string, string> = {
  ups: 'ups', usps: 'usps', fedex: 'fedex', dhl: 'dhl', royal_mail: 'royal-mail', canada_post: 'canada-post', australia_post: 'australia-post',
  deutsche_post: 'deutsch-post', sf_express: 'sf-express', china_post: 'china-post', yunexpress: 'yunexpress', dpd: 'dpd', gls: 'gls', postnl: 'postnl',
};

const STATES_17TRACK: Record<string, ShipmentState> = {
  NotFound: 'pending', InfoReceived: 'info_received', InTransit: 'in_transit', Expired: 'expired', AvailableForPickup: 'available_for_pickup',
  OutForDelivery: 'out_for_delivery', DeliveryFailure: 'failed_attempt', Delivered: 'delivered', Exception: 'exception',
};
const STATES_AFTERSHIP: Record<string, ShipmentState> = {
  Pending: 'pending', InfoReceived: 'info_received', InTransit: 'in_transit', OutForDelivery: 'out_for_delivery', AttemptFail: 'failed_attempt',
  Delivered: 'delivered', AvailableForPickup: 'available_for_pickup', Exception: 'exception', Expired: 'expired',
};

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 300) : null);

/**
 * Shipment status from 17TRACK or AfterShip, with the store's own API key.
 * Only the tracking number (and the carrier code, when known) leave
 * ChatHound: no names, addresses or order details.
 */
@Injectable()
export class ShipmentService {
  private readonly logger = new Logger('Shipments');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly box: SecretBox,
    private readonly audit: AuditService,
  ) {}

  private async config(storeId: string): Promise<{ provider: ShipmentProvider; apiKey: string } | null> {
    const s = await this.db.selectFrom('stores').select('shipment_tracking').where('id', '=', storeId).executeTakeFirst();
    if (!s?.shipment_tracking) return null;
    const c = parseJson<{ provider?: ShipmentProvider; apiKey?: string }>(this.box.decrypt(s.shipment_tracking), {});
    return c.provider && c.apiKey ? { provider: c.provider, apiKey: c.apiKey } : null;
  }

  async settings(storeId: string) {
    const c = await this.config(storeId);
    return { provider: c?.provider ?? null, apiKey: c ? maskSecret(c.apiKey) : null };
  }

  /** Which service (if any) gets tracking numbers: shown in the AI trust centre. */
  async provider(storeId: string): Promise<ShipmentProvider | null> {
    return (await this.config(storeId))?.provider ?? null;
  }

  async updateSettings(actor: Actor, storeId: string, dto: { provider: ShipmentProvider | null; apiKey?: string | null }) {
    if (dto.provider === null) {
      await this.db.updateTable('stores').set({ shipment_tracking: null, updated_at: new Date() }).where('id', '=', storeId).execute();
      await this.db.deleteFrom('shipment_status').where('store_id', '=', storeId).execute();
    } else {
      if (!SHIPMENT_PROVIDERS.includes(dto.provider)) throw invalid('Unknown tracking service');
      const current = await this.config(storeId);
      const keep = dto.apiKey === undefined || dto.apiKey === null || isMaskedSecret(dto.apiKey);
      const apiKey = keep ? (current?.provider === dto.provider ? current.apiKey : null) : dto.apiKey!.trim();
      if (!apiKey) throw invalid('Enter the API key of your tracking service account');
      await this.db.updateTable('stores').set({ shipment_tracking: this.box.encrypt(JSON.stringify({ provider: dto.provider, apiKey })), updated_at: new Date() }).where('id', '=', storeId).execute();
      if (current?.provider !== dto.provider) await this.db.deleteFrom('shipment_status').where('store_id', '=', storeId).execute();
    }
    await this.audit.record(actor, { action: 'store.shipment_tracking_updated', entityType: 'store', entityId: storeId, changes: { provider: dto.provider } });
    return this.settings(storeId);
  }

  /**
   * Status for a tracking number: cached for an hour. Null when no service is
   * set up; a failed lookup returns null too (and is not retried for ten minutes).
   */
  async status(storeId: string, number: string, carrier: string | null, opts: { fresh?: boolean } = {}): Promise<ShipmentStatus | null> {
    const cfg = await this.config(storeId);
    const n = number.trim().slice(0, 64);
    if (!cfg || !n) return null;
    if (!opts.fresh) {
      const cached = await this.db.selectFrom('shipment_status').selectAll().where('store_id', '=', storeId).where('tracking_number', '=', n).executeTakeFirst();
      if (cached && cached.provider === cfg.provider) {
        const age = Date.now() - new Date(cached.fetched_at).getTime();
        if (cached.error ? age < ERROR_TTL_MS : age < TTL_MS) return cached.error ? null : parseJson<ShipmentStatus | null>(cached.data, null);
      }
    }
    let result: ShipmentStatus | null = null;
    let error: string | null = null;
    try {
      result = cfg.provider === '17track' ? await this.from17track(cfg.apiKey, n) : await this.fromAftership(cfg.apiKey, n, carrier);
    } catch (e) {
      error = (e instanceof Error ? e.message : String(e)).slice(0, 255);
      this.logger.warn(`${cfg.provider} lookup failed: ${error}`);
    }
    const now = new Date();
    const row = { store_id: storeId, tracking_number: n, provider: cfg.provider, data: result ? JSON.stringify(result) : null, error, fetched_at: now };
    await this.db.insertInto('shipment_status').values(row).onDuplicateKeyUpdate({ provider: row.provider, data: row.data, error: row.error, fetched_at: now }).execute();
    if (opts.fresh && error) throw invalid(error);
    return result;
  }

  private async call(url: string, init: RequestInit) {
    const res = await external.fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    const text = await res.text();
    const body = text ? parseJson<any>(text, null) : null;
    if (res.status === 401 || res.status === 403) throw new Error('The tracking service rejected the API key');
    if (res.status === 429) throw new Error('The tracking service is rate-limiting or the quota is used up');
    if (!res.ok && res.status !== 404) throw new Error(`Tracking service error (HTTP ${res.status})`);
    return { status: res.status, body };
  }

  /** 17TRACK API v2.2: register the number once, then read its track info. */
  private async from17track(apiKey: string, number: string): Promise<ShipmentStatus> {
    const headers = { '17token': apiKey, 'content-type': 'application/json' };
    const base = 'https://api.17track.net/track/v2.2';
    const get = () => this.call(`${base}/gettrackinfo`, { method: 'POST', headers, body: JSON.stringify([{ number }]) });
    let r = await get();
    if (r.body?.code !== undefined && r.body.code !== 0) throw new Error(`17TRACK error ${r.body.code}`);
    let item = r.body?.data?.accepted?.[0];
    if (!item) {
      // Not registered yet: register (counts against the store's 17TRACK quota once), then read.
      const reg = await this.call(`${base}/register`, { method: 'POST', headers, body: JSON.stringify([{ number }]) });
      const rejected = reg.body?.data?.rejected?.[0];
      if (rejected && !/already/i.test(String(rejected.error?.message ?? ''))) throw new Error(`17TRACK: ${String(rejected.error?.message ?? 'number rejected').slice(0, 200)}`);
      r = await get();
      item = r.body?.data?.accepted?.[0];
    }
    const info = item?.track_info ?? {};
    const latest = info.latest_event ?? null;
    const raw = String(info.latest_status?.status ?? 'NotFound');
    return {
      number,
      provider: '17track',
      state: STATES_17TRACK[raw] ?? 'unknown',
      lastEvent: latest ? { time: str(latest.time_iso ?? latest.time_utc), description: str(latest.description), location: str(latest.location) } : null,
      estimatedDelivery: str(info.time_metrics?.estimated_delivery_date?.from) ?? str(info.time_metrics?.estimated_delivery_date?.to),
      checkedAt: new Date().toISOString(),
    };
  }

  /** AfterShip Tracking API (2024-07): find the tracking, create it when missing. */
  private async fromAftership(apiKey: string, number: string, carrier: string | null): Promise<ShipmentStatus> {
    const headers = { 'as-api-key': apiKey, 'content-type': 'application/json' };
    const base = 'https://api.aftership.com/tracking/2024-07';
    let r = await this.call(`${base}/trackings?tracking_numbers=${encodeURIComponent(number)}`, { method: 'GET', headers });
    let t = r.body?.data?.trackings?.[0];
    if (!t) {
      const code = detectCarrier(carrier, number)?.code;
      const slug = code ? AFTERSHIP_SLUGS[code] : undefined;
      r = await this.call(`${base}/trackings`, { method: 'POST', headers, body: JSON.stringify({ tracking_number: number, ...(slug && { slug }) }) });
      t = r.body?.data?.tracking ?? r.body?.data;
    }
    const checkpoints: any[] = Array.isArray(t?.checkpoints) ? t.checkpoints : [];
    const last = checkpoints[checkpoints.length - 1] ?? null;
    const where = last ? str(last.location) ?? ([last.city, last.state, last.country_region ?? last.country_iso3].filter(Boolean).join(', ') || null) : null;
    return {
      number,
      provider: 'aftership',
      state: STATES_AFTERSHIP[String(t?.tag ?? '')] ?? (t ? 'unknown' : 'pending'),
      lastEvent: last ? { time: str(last.checkpoint_time), description: str(last.message), location: where } : null,
      estimatedDelivery: str(t?.courier_estimated_delivery_date?.estimated_delivery_date) ?? str(t?.expected_delivery) ?? str(t?.aftership_estimated_delivery_date?.estimated_delivery_date),
      checkedAt: new Date().toISOString(),
    };
  }
}
