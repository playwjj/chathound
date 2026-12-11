import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import { AuditService } from '../audit/audit.service.js';
import { JobsService } from '../jobs/jobs.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { parseJson } from '../common/json.js';
import { maskSecret, SecretBox } from '../common/secrets.js';
import { INTENT_NAMES, MIN_CONFIDENCE, TIER_A_INTENTS } from './guardrails.js';
import type { ModelEndpoint } from './provider.js';

interface StoredEndpoint {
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
};

export interface EndpointInput {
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
}

/** Per-store BYOK model settings. Keys are encrypted and only ever shown masked. */
@Injectable()
export class AiSettingsService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly box: SecretBox,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
  ) {}

  private async stored(storeId: string): Promise<StoredSettings> {
    const s = await this.db.selectFrom('stores').select('ai_settings').where('id', '=', storeId).executeTakeFirst();
    if (!s) throw notFound('Store');
    return { ...DEFAULTS, ...parseJson<Partial<StoredSettings>>(s.ai_settings, {}) };
  }

  private open(e: StoredEndpoint | null): ModelEndpoint | null {
    if (!e) return null;
    return { baseUrl: e.baseUrl, apiKey: e.apiKey ? this.box.decrypt(e.apiKey) : '', model: e.model, inputPrice: e.inputPrice, outputPrice: e.outputPrice };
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
      autoReply: s.autoReply,
      disabledIntents: s.disabledIntents,
      drafts: s.drafts,
      shareOrderData: s.shareOrderData,
      minConfidence: s.minConfidence,
      styleGuide: s.styleGuide,
    };
  }

  async view(storeId: string) {
    const s = await this.stored(storeId);
    const ep = (e: StoredEndpoint | null) =>
      e ? { baseUrl: e.baseUrl, model: e.model, apiKey: e.apiKey ? maskSecret(this.box.decrypt(e.apiKey)) : null, inputPrice: e.inputPrice ?? 0, outputPrice: e.outputPrice ?? 0 } : null;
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
    // An omitted key keeps the stored one (the console only ever sees it masked).
    const apiKey = input.apiKey === undefined ? (current?.apiKey ?? null) : input.apiKey ? this.box.encrypt(input.apiKey) : null;
    return {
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
      embedding: this.endpoint(dto.embedding, cur.embedding),
      ...(dto.autoReply !== undefined && { autoReply: dto.autoReply }),
      ...(dto.disabledIntents !== undefined && { disabledIntents: [...new Set(dto.disabledIntents)] }),
      ...(dto.drafts !== undefined && { drafts: dto.drafts }),
      ...(dto.shareOrderData !== undefined && { shareOrderData: dto.shareOrderData }),
      ...(dto.minConfidence !== undefined && { minConfidence: dto.minConfidence }),
      ...(dto.styleGuide !== undefined && { styleGuide: dto.styleGuide.slice(0, 4000) }),
    };
    if (next.enabled && !next.main) throw invalid('Configure the main model before enabling AI');
    await this.db.updateTable('stores').set({ ai_settings: JSON.stringify(next), updated_at: new Date() }).where('id', '=', storeId).execute();
    // New or different embedding model: vectors made with another model (or none) are useless, rebuild them.
    const embedKey = (e: StoredEndpoint | null) => (e ? `${e.baseUrl}|${e.model}` : '');
    if (next.embedding && embedKey(next.embedding) !== embedKey(cur.embedding)) {
      await this.jobs.enqueue('kb.reindex_store', { storeId }, { dedupeKey: `kb.reindex:${storeId}` });
    }
    const logged = { ...dto, main: dto.main ? { ...dto.main, apiKey: dto.main.apiKey ? '(changed)' : undefined } : dto.main, fast: dto.fast ? { ...dto.fast, apiKey: dto.fast.apiKey ? '(changed)' : undefined } : dto.fast, embedding: dto.embedding ? { ...dto.embedding, apiKey: dto.embedding.apiKey ? '(changed)' : undefined } : dto.embedding };
    await this.audit.record(actor, { action: 'ai.settings_updated', entityType: 'store', entityId: storeId, changes: logged });
    return this.view(storeId);
  }
}
