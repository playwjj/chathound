import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import { AuditService } from '../audit/audit.service.js';
import { JobsService } from '../jobs/jobs.js';
import { HealthService } from '../maintenance/health.service.js';
import { ApiError } from '../common/errors.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { parseJson } from '../common/json.js';
import { isMaskedSecret, maskSecret, SecretBox } from '../common/secrets.js';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { INTENT_NAMES, MIN_CONFIDENCE, TIER_A_INTENTS } from './guardrails.js';
import type { ModelEndpoint } from './provider.js';

interface StoredEndpoint {
  kind?: 'openai' | 'anthropic';
  baseUrl: string;
  /** SecretBox-encrypted. */
  apiKey: string | null;
  model: string;
  inputPrice?: number;
  outputPrice?: number;
}

interface StoredSettings {
  enabled: boolean;
  main: StoredEndpoint | null;
  fast: StoredEndpoint | null;
  embedding: StoredEndpoint | null;
  autoReply: boolean;
  disabledIntents: string[];
  drafts: boolean;
  /** Send order data (status, items, tracking) to the model. Off: order questions go to humans. */
  shareOrderData: boolean;
  minConfidence: number;
  /** Extra instructions for tone (never weakens guardrails: they are code). */
  styleGuide: string;
  /** USD per calendar month (UTC); 0 = no limit. At the limit AI pauses and conversations go to humans. */
  monthlyBudget: number;
}

const DEFAULTS: StoredSettings = {
  enabled: false,
  main: null,
  fast: null,
  embedding: null,
  autoReply: false,
  disabledIntents: [],
  drafts: true,
  shareOrderData: true,
  minConfidence: MIN_CONFIDENCE,
  styleGuide: '',
  monthlyBudget: 0,
};

export interface EndpointInput {
  kind?: 'openai' | 'anthropic';
  baseUrl: string;
  apiKey?: string | null;
  model: string;
  inputPrice?: number;
  outputPrice?: number;
}

export interface AiConfig {
  enabled: boolean;
  main: ModelEndpoint | null;
  fast: ModelEndpoint | null;
  embedding: ModelEndpoint | null;
  autoReply: boolean;
  disabledIntents: string[];
  drafts: boolean;
  shareOrderData: boolean;
  minConfidence: number;
  styleGuide: string;
  monthlyBudget: number;
}

/** Per-store BYOK model settings. Keys are encrypted and only ever shown masked. */
@Injectable()
export class AiSettingsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly box: SecretBox,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
    health: HealthService,
  ) {
    health.budgetProbe = async (storeId) => {
      const s = await this.spend(storeId);
      return { budget: s.budget, spent: s.spent };
    };
  }

  private readonly spendCache = new Map<string, { at: number; spent: number; budget: number }>();

  /** Spend this calendar month (UTC) against the store's budget. Cached for 30 s. */
  async spend(storeId: string): Promise<{ spent: number; budget: number; exceeded: boolean }> {
    const hit = this.spendCache.get(storeId);
    if (hit && Date.now() - hit.at < 30_000) return { spent: hit.spent, budget: hit.budget, exceeded: hit.budget > 0 && hit.spent >= hit.budget };
    const { monthlyBudget } = await this.stored(storeId);
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const row = await this.db.selectFrom('ai_runs').select((eb) => eb.fn.sum<number>('cost').as('c')).where('store_id', '=', storeId).where('created_at', '>=', monthStart).executeTakeFirst();
    const spent = Math.round(Number(row?.c ?? 0) * 10000) / 10000;
    this.spendCache.set(storeId, { at: Date.now(), spent, budget: monthlyBudget });
    return { spent, budget: monthlyBudget, exceeded: monthlyBudget > 0 && spent >= monthlyBudget };
  }

  /** For on-demand AI actions: a clear error instead of a model call past the budget. */
  async assertBudget(storeId: string) {
    if ((await this.spend(storeId)).exceeded) {
      throw new ApiError(402, 'ai_budget_reached', 'The AI budget for this month is used up. Raise it in Settings → AI, or AI resumes next month.');
    }
  }

  private async stored(storeId: string): Promise<StoredSettings> {
    const s = await this.db.selectFrom('stores').select('ai_settings').where('id', '=', storeId).executeTakeFirst();
    if (!s) throw notFound('Store');
    return { ...DEFAULTS, ...parseJson<Partial<StoredSettings>>(s.ai_settings, {}) };
  }

  private open(e: StoredEndpoint | null): ModelEndpoint | null {
    if (!e) return null;
    return { kind: e.kind ?? 'openai', baseUrl: e.baseUrl, apiKey: e.apiKey ? this.box.decrypt(e.apiKey) : '', model: e.model, inputPrice: e.inputPrice, outputPrice: e.outputPrice };
  }

  /** Decrypted config for internal use. The fast model falls back to the main one. */
  async config(storeId: string): Promise<AiConfig> {
    const s = await this.stored(storeId);
    const main = this.open(s.main);
    return {
      enabled: s.enabled && !!main,
      main,
      fast: this.open(s.fast) ?? main,
      embedding: this.open(s.embedding),
      // A public demo never sends AI replies, whatever the stored switch says.
      autoReply: s.autoReply && !this.cfg.demoMode,
      disabledIntents: s.disabledIntents,
      drafts: s.drafts,
      shareOrderData: s.shareOrderData,
      minConfidence: s.minConfidence,
      styleGuide: s.styleGuide,
      monthlyBudget: s.monthlyBudget,
    };
  }

  async view(storeId: string) {
    const s = await this.stored(storeId);
    const ep = (e: StoredEndpoint | null) =>
      e ? { kind: e.kind ?? 'openai', baseUrl: e.baseUrl, model: e.model, apiKey: e.apiKey ? maskSecret(this.box.decrypt(e.apiKey)) : null, inputPrice: e.inputPrice ?? 0, outputPrice: e.outputPrice ?? 0 } : null;
    return {
      enabled: s.enabled,
      main: ep(s.main),
      fast: ep(s.fast),
      embedding: ep(s.embedding),
      autoReply: s.autoReply,
      disabledIntents: s.disabledIntents,
      drafts: s.drafts,
      shareOrderData: s.shareOrderData,
      minConfidence: s.minConfidence,
      styleGuide: s.styleGuide,
      monthlyBudget: s.monthlyBudget,
      spentThisMonth: (await this.spend(storeId)).spent,
      /** Fixed by the product; listed so the console can show what auto-replies may cover. */
      tierAIntents: TIER_A_INTENTS,
      intents: INTENT_NAMES,
    };
  }

  private endpoint(input: EndpointInput | null | undefined, current: StoredEndpoint | null): StoredEndpoint | null {
    if (input === null) return null;
    if (input === undefined) return current;
    if (!/^https?:\/\//.test(input.baseUrl)) throw invalid('Base URL starts with http:// or https://');
    if (!input.model?.trim()) throw invalid('Model name is required');
    // An omitted key — or the masked value echoed back from the view — keeps the stored one.
    const keep = input.apiKey === undefined || (typeof input.apiKey === 'string' && isMaskedSecret(input.apiKey));
    const apiKey = keep ? (current?.apiKey ?? null) : input.apiKey ? this.box.encrypt(input.apiKey) : null;
    return {
      kind: input.kind === 'anthropic' ? 'anthropic' : 'openai',
      baseUrl: input.baseUrl.replace(/\/+$/, ''),
      apiKey,
      model: input.model.trim(),
      inputPrice: Math.max(0, Number(input.inputPrice ?? 0)),
      outputPrice: Math.max(0, Number(input.outputPrice ?? 0)),
    };
  }

  async update(
    actor: Actor,
    storeId: string,
    dto: {
      enabled?: boolean;
      main?: EndpointInput | null;
      fast?: EndpointInput | null;
      embedding?: EndpointInput | null;
      autoReply?: boolean;
      disabledIntents?: string[];
      drafts?: boolean;
      shareOrderData?: boolean;
      minConfidence?: number;
      styleGuide?: string;
      monthlyBudget?: number;
    },
  ) {
    const cur = await this.stored(storeId);
    if (dto.disabledIntents?.some((i) => !TIER_A_INTENTS.includes(i as never))) {
      throw invalid('Only tier A intents can be switched off', { tierA: TIER_A_INTENTS });
    }
    if (dto.minConfidence !== undefined && (dto.minConfidence < MIN_CONFIDENCE || dto.minConfidence > 1)) {
      throw invalid(`Minimum confidence is between ${MIN_CONFIDENCE} and 1 (it can only be made stricter)`);
    }
    const next: StoredSettings = {
      ...cur,
      ...(dto.enabled !== undefined && { enabled: dto.enabled }),
      main: this.endpoint(dto.main, cur.main),
      fast: this.endpoint(dto.fast, cur.fast),
      embedding: dto.embedding?.kind === 'anthropic' ? (() => { throw invalid('Claude has no embeddings API: pick an OpenAI-compatible embedding endpoint (or leave it empty for keyword search)'); })() : this.endpoint(dto.embedding, cur.embedding),
      ...(dto.autoReply !== undefined && { autoReply: dto.autoReply }),
      ...(dto.disabledIntents !== undefined && { disabledIntents: [...new Set(dto.disabledIntents)] }),
      ...(dto.drafts !== undefined && { drafts: dto.drafts }),
      ...(dto.shareOrderData !== undefined && { shareOrderData: dto.shareOrderData }),
      ...(dto.minConfidence !== undefined && { minConfidence: dto.minConfidence }),
      ...(dto.styleGuide !== undefined && { styleGuide: dto.styleGuide.slice(0, 4000) }),
      ...(dto.monthlyBudget !== undefined && { monthlyBudget: Math.max(0, Math.round(dto.monthlyBudget * 100) / 100) }),
    };
    if (next.enabled && !next.main) throw invalid('Configure the main model before enabling AI');
    await this.db.updateTable('stores').set({ ai_settings: JSON.stringify(next), updated_at: new Date() }).where('id', '=', storeId).execute();
    this.spendCache.delete(storeId);
    // New or different embedding model: vectors made with another model (or none) are useless, rebuild them.
    const embedKey = (e: StoredEndpoint | null) => (e ? `${e.baseUrl}|${e.model}` : '');
    if (next.embedding && embedKey(next.embedding) !== embedKey(cur.embedding)) {
      await this.jobs.enqueue('kb.reindex_store', { storeId }, { dedupeKey: `kb.reindex:${storeId}` });
    }
    const keyMark = (e: EndpointInput | null | undefined) => (e ? { ...e, apiKey: e.apiKey && !isMaskedSecret(e.apiKey) ? '(changed)' : undefined } : e);
    const logged = { ...dto, main: keyMark(dto.main), fast: keyMark(dto.fast), embedding: keyMark(dto.embedding) };
    await this.audit.record(actor, { action: 'ai.settings_updated', entityType: 'store', entityId: storeId, changes: logged });
    return this.view(storeId);
  }
}
