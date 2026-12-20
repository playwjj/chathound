import { Inject, Injectable, Logger } from '@nestjs/common';
import { DATABASE, type Database } from '../db/database.js';
import type { Selectable } from 'kysely';
import type { KbArticlesTable } from '../db/schema.js';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { newId } from '../common/ids.js';
import type { Page } from '../common/pagination.js';
import { JobsService } from '../jobs/jobs.js';
import { AiSettingsService } from '../ai/ai-settings.service.js';
import { AiRunsService } from '../ai/runs.service.js';
import { cost, embed } from '../ai/provider.js';
import { CommerceService } from '../commerce/commerce.service.js';
import type { NormalizedProduct } from '../commerce/connectors.js';

export type KbSource = 'manual' | 'product' | 'reply';

export function articleView(a: Selectable<KbArticlesTable>) {
  return {
    id: a.id,
    storeId: a.store_id,
    source: a.source as KbSource,
    title: a.title,
    body: a.body,
    isActive: a.is_active === 1,
    version: a.version,
    externalRef: a.external_ref,
    isPublic: a.is_public === 1,
    slug: a.slug,
    category: a.category,
    language: a.language ?? null,
    indexedAt: a.indexed_at,
    createdAt: a.created_at,
    updatedAt: a.updated_at,
  };
}

export interface KbHit {
  /** Stable source id the model cites: kb:<chunk id>. */
  sourceId: string;
  articleId: string;
  title: string;
  source: KbSource;
  content: string;
  score: number;
}

/** An article language tag ("en", "zh-cn"), lowercased; empty means any language. */
export function articleLanguage(raw: string | null | undefined): string | null {
  const v = (raw ?? '').trim().toLowerCase();
  if (!v) return null;
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(v)) throw invalid('Language: a code like en, de or zh-CN');
  return v;
}

/** URL slug from a title: ASCII words, else a short id-based fallback (CJK titles). */
export function slugify(title: string, id: string): string {
  const base = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/, '');
  return base.length >= 3 ? base : `a-${id.slice(-8).toLowerCase()}`;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,118}[a-z0-9]$/;

/** Split into ~800 character chunks on paragraph boundaries, title kept as context. */
export function chunkText(title: string, body: string, size = 800): string[] {
  const paras = body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  let cur = '';
  for (const p of paras) {
    if (cur && cur.length + p.length + 2 > size) {
      chunks.push(cur);
      cur = '';
    }
    if (p.length > size) {
      for (let i = 0; i < p.length; i += size) chunks.push(p.slice(i, i + size));
      continue;
    }
    cur = cur ? `${cur}\n\n${p}` : p;
  }
  if (cur) chunks.push(cur);
  if (!chunks.length) chunks.push('');
  return chunks.map((c) => `${title}\n\n${c}`.trim());
}

/** Word tokens for Latin text, character bigrams for CJK (no spaces between words). */
export function tokens(text: string): string[] {
  const out: string[] = [];
  const lower = text.toLowerCase();
  for (const w of lower.match(/[a-z0-9]+/g) ?? []) if (w.length > 1 && !STOP.has(w)) out.push(w);
  for (const run of lower.match(/[぀-ヿ㐀-鿿가-힯]+/g) ?? []) {
    if (run.length === 1) out.push(run);
    for (let i = 0; i < run.length - 1; i++) out.push(run.slice(i, i + 2));
  }
  return out;
}

const STOP = new Set(['the', 'and', 'for', 'you', 'your', 'are', 'can', 'what', 'how', 'is', 'do', 'does', 'my', 'me', 'to', 'of', 'in', 'on', 'it', 'a', 'an', 'or', 'be', 'with', 'this', 'that', 'we', 'our', 'i', 'have', 'has', 'when', 'will']);

function cosineCached(q: number[], qNorm: number, d: { v: Float32Array; norm: number }): number {
  let dot = 0;
  const n = Math.min(q.length, d.v.length);
  for (let i = 0; i < n; i++) dot += q[i]! * d.v[i]!;
  return qNorm && d.norm ? dot / (qNorm * d.norm) : 0;
}

/**
 * Knowledge base: policies/FAQ written by the merchant, the product catalog
 * synced from the store, and good agent replies saved for reuse. Retrieval
 * uses embeddings (BYOK) when configured, else keyword scoring.
 */
@Injectable()
export class KnowledgeService {
  private readonly logger = new Logger('Knowledge');

  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
    private readonly ai: AiSettingsService,
    private readonly runs: AiRunsService,
    commerce: CommerceService,
  ) {
    jobs.register({ type: 'kb.index', maxAttempts: 3, run: (ctx) => this.index(ctx.job.payload.articleId) });
    jobs.register({ type: 'kb.reindex_store', maxAttempts: 2, run: (ctx) => this.reindexStore(ctx.job.payload.storeId) });
    commerce.productSink = (storeId, connectionId, products, done, seen) => this.syncProducts(storeId, connectionId, products, done, seen);
  }

  async row(id: string) {
    const a = await this.db.selectFrom('kb_articles').selectAll().where('id', '=', id).executeTakeFirst();
    if (!a) throw notFound('Article');
    return a;
  }

  async list(q: { page: number; pageSize: number; storeId?: string; storeIds?: string[]; source?: string; q?: string; isPublic?: boolean; category?: string }): Promise<Page<unknown>> {
    let query = this.db.selectFrom('kb_articles');
    if (q.isPublic !== undefined) query = query.where('is_public', '=', q.isPublic ? 1 : 0);
    if (q.category) query = query.where('category', '=', q.category);
    if (q.storeId) query = query.where('store_id', '=', q.storeId);
    if (q.storeIds) query = query.where('store_id', 'in', q.storeIds.length ? q.storeIds : ['-']);
    if (q.source) query = query.where('source', '=', q.source);
    if (q.q) {
      const like = `%${q.q.replace(/[%_\\]/g, '\\$&')}%`;
      query = query.where((eb) => eb.or([eb('title', 'like', like), eb('body', 'like', like)]));
    }
    const [rows, count] = await Promise.all([
      query.selectAll().orderBy('updated_at', 'desc').limit(q.pageSize).offset((q.page - 1) * q.pageSize).execute(),
      query.select((eb) => eb.fn.countAll<number>().as('n')).executeTakeFirstOrThrow(),
    ]);
    return { data: rows.map(articleView), page: q.page, pageSize: q.pageSize, total: Number(count.n) };
  }

  async get(id: string) {
    return articleView(await this.row(id));
  }

  /** A slug free within the store: the requested one (must be valid and free) or one derived from the title. */
  private async uniqueSlug(storeId: string, id: string, title: string, requested?: string | null) {
    if (requested) {
      if (!SLUG_RE.test(requested)) throw invalid('Slug: lowercase letters, digits and dashes (2-120)');
      const taken = await this.db.selectFrom('kb_articles').select('id').where('store_id', '=', storeId).where('slug', '=', requested).where('id', '!=', id).executeTakeFirst();
      if (taken) throw invalid('Another article already uses this slug');
      return requested;
    }
    const base = slugify(title, id);
    for (let i = 1; ; i++) {
      const candidate = i === 1 ? base : `${base}-${i}`;
      const taken = await this.db.selectFrom('kb_articles').select('id').where('store_id', '=', storeId).where('slug', '=', candidate).where('id', '!=', id).executeTakeFirst();
      if (!taken) return candidate;
    }
  }

  async create(
    actor: Actor,
    dto: { storeId: string; title: string; body: string; source?: KbSource; isActive?: boolean; externalRef?: string | null; isPublic?: boolean; slug?: string | null; category?: string | null; language?: string | null },
  ) {
    const store = await this.db.selectFrom('stores').select('id').where('id', '=', dto.storeId).executeTakeFirst();
    if (!store) throw notFound('Store');
    if (!dto.title.trim() || !dto.body.trim()) throw invalid('Title and text are required');
    if (dto.isPublic && (dto.source ?? 'manual') !== 'manual') throw invalid('Only written articles can be published to the help center');
    const id = newId();
    const now = new Date();
    const slug = dto.isPublic || dto.slug ? await this.uniqueSlug(dto.storeId, id, dto.title.trim(), dto.slug) : null;
    await this.db
      .insertInto('kb_articles')
      .values({
        id,
        store_id: dto.storeId,
        source: dto.source ?? 'manual',
        title: dto.title.trim().slice(0, 500),
        body: dto.body,
        is_active: dto.isActive === false ? 0 : 1,
        version: 1,
        external_ref: dto.externalRef ?? null,
        is_public: dto.isPublic ? 1 : 0,
        slug,
        category: dto.category?.trim() || null,
        language: articleLanguage(dto.language),
        indexed_at: null,
        created_by: actor.userId,
        created_at: now,
        updated_at: now,
      })
      .execute();
    await this.writeChunks(id);
    await this.jobs.enqueue('kb.index', { articleId: id }, { dedupeKey: `kb.index:${id}` });
    await this.audit.record(actor, { action: 'kb.created', entityType: 'kb_article', entityId: id, changes: { title: dto.title, source: dto.source ?? 'manual' } });
    return this.get(id);
  }

  async update(actor: Actor, id: string, dto: { title?: string; body?: string; isActive?: boolean; isPublic?: boolean; slug?: string | null; category?: string | null; language?: string | null }) {
    const a = await this.row(id);
    if (dto.isPublic && a.source !== 'manual') throw invalid('Only written articles can be published to the help center');
    // Publishing gives the article a stable address; an explicit slug replaces it.
    let slug: string | null | undefined;
    if (dto.slug) slug = await this.uniqueSlug(a.store_id, id, dto.title ?? a.title, dto.slug);
    else if (dto.isPublic && !a.slug) slug = await this.uniqueSlug(a.store_id, id, dto.title ?? a.title);
    const contentChanged = (dto.title !== undefined && dto.title !== a.title) || (dto.body !== undefined && dto.body !== a.body);
    await this.db
      .updateTable('kb_articles')
      .set({
        ...(dto.title !== undefined && { title: dto.title.slice(0, 500) }),
        ...(dto.body !== undefined && { body: dto.body }),
        ...(dto.isActive !== undefined && { is_active: dto.isActive ? 1 : 0 }),
        ...(dto.isPublic !== undefined && { is_public: dto.isPublic ? 1 : 0 }),
        ...(slug !== undefined && { slug }),
        ...(dto.category !== undefined && { category: dto.category?.trim() || null }),
        ...(dto.language !== undefined && { language: articleLanguage(dto.language) }),
        ...(contentChanged && { version: a.version + 1, indexed_at: null }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    if (contentChanged) {
      await this.writeChunks(id);
      await this.jobs.enqueue('kb.index', { articleId: id }, { dedupeKey: `kb.index:${id}` });
    }
    await this.audit.record(actor, { action: 'kb.updated', entityType: 'kb_article', entityId: id, changes: { ...dto, body: dto.body !== undefined ? '(changed)' : undefined, version: contentChanged ? a.version + 1 : a.version } });
    return this.get(id);
  }

  async remove(actor: Actor, id: string) {
    await this.row(id);
    await this.db.deleteFrom('kb_articles').where('id', '=', id).execute();
    await this.audit.record(actor, { action: 'kb.deleted', entityType: 'kb_article', entityId: id });
  }

  /** Save an agent reply (and the question it answered) as a knowledge entry. */
  async saveReply(actor: Actor, messageId: string, title?: string) {
    const m = await this.db
      .selectFrom('messages')
      .innerJoin('conversations', 'conversations.id', 'messages.conversation_id')
      .select(['messages.id', 'messages.body_text', 'messages.direction', 'messages.kind', 'messages.created_at', 'conversations.id as cid', 'conversations.store_id', 'conversations.subject'])
      .where('messages.id', '=', messageId)
      .executeTakeFirst();
    if (!m || m.kind !== 'message' || m.direction !== 'out') throw invalid('Only replies sent to customers can be saved');
    const question = await this.db
      .selectFrom('messages')
      .select('body_text')
      .where('conversation_id', '=', m.cid)
      .where('direction', '=', 'in')
      .where('created_at', '<=', m.created_at)
      .orderBy('created_at', 'desc')
      .executeTakeFirst();
    const body = question ? `Question: ${question.body_text.slice(0, 2000)}\n\nAnswer: ${m.body_text}` : m.body_text;
    return this.create(actor, { storeId: m.store_id, title: title || m.subject || 'Saved reply', body, source: 'reply', externalRef: m.id });
  }

  private async writeChunks(articleId: string) {
    const a = await this.row(articleId);
    const pieces = chunkText(a.title, a.body);
    await this.db.transaction().execute(async (trx) => {
      await trx.deleteFrom('kb_chunks').where('article_id', '=', articleId).execute();
      await trx
        .insertInto('kb_chunks')
        .values(pieces.map((content, seq) => ({ id: newId(), article_id: articleId, store_id: a.store_id, seq, content, embedding: null, embedding_model: null })))
        .execute();
    });
  }

  /** Job: embed an article's chunks (no-op without an embedding model: keyword search still works). */
  async index(articleId: string) {
    const a = await this.db.selectFrom('kb_articles').selectAll().where('id', '=', articleId).executeTakeFirst();
    if (!a) return { skipped: 'deleted' };
    const cfg = await this.ai.config(a.store_id);
    // No embedding model, or the AI budget is used up: keyword search still works.
    if (!cfg.embedding || (await this.ai.spend(a.store_id)).exceeded) {
      await this.db.updateTable('kb_articles').set({ indexed_at: new Date() }).where('id', '=', articleId).execute();
      return { mode: 'keyword' };
    }
    const chunks = await this.db.selectFrom('kb_chunks').select(['id', 'content']).where('article_id', '=', articleId).orderBy('seq').execute();
    const started = Date.now();
    let tokensUsed = 0;
    for (let i = 0; i < chunks.length; i += 32) {
      const batch = chunks.slice(i, i + 32);
      // Bounded per batch: a dead embedding endpoint must not monopolise workers for tens of minutes.
      const { vectors, tokens: t } = await embed(cfg.embedding, batch.map((c) => c.content), { timeoutMs: 30_000, attempts: 2 });
      tokensUsed += t;
      for (let j = 0; j < batch.length; j++) {
        await this.db.updateTable('kb_chunks').set({ embedding: JSON.stringify(vectors[j]), embedding_model: cfg.embedding.model }).where('id', '=', batch[j]!.id).execute();
      }
    }
    await this.db.updateTable('kb_articles').set({ indexed_at: new Date() }).where('id', '=', articleId).execute();
    await this.runs.record({
      storeId: a.store_id,
      purpose: 'embed',
      model: cfg.embedding.model,
      inputSummary: `Index "${a.title}" (${chunks.length} chunks)`,
      promptTokens: tokensUsed,
      completionTokens: 0,
      cost: cost(cfg.embedding, tokensUsed, 0),
      latencyMs: Date.now() - started,
      disposition: 'embedded',
    });
    return { mode: 'embedding', chunks: chunks.length };
  }

  async reindexStore(storeId: string) {
    const ids = await this.db.selectFrom('kb_articles').select('id').where('store_id', '=', storeId).execute();
    for (const { id } of ids) await this.jobs.enqueue('kb.index', { articleId: id }, { dedupeKey: `kb.index:${id}` });
    return { articles: ids.length };
  }

  /** Retrieval mode for the console ("semantic" vs "keyword, reduced quality"). */
  async mode(storeId: string): Promise<{ mode: 'embedding' | 'keyword'; unindexed: number }> {
    const cfg = await this.ai.config(storeId);
    if (!cfg.embedding) return { mode: 'keyword', unindexed: 0 };
    const row = await this.db
      .selectFrom('kb_chunks')
      .innerJoin('kb_articles', 'kb_articles.id', 'kb_chunks.article_id')
      .select((eb) => eb.fn.count<number>('kb_chunks.article_id').distinct().as('n'))
      .where('kb_chunks.store_id', '=', storeId)
      .where('kb_articles.is_active', '=', 1)
      .where((eb) => eb.or([eb('kb_chunks.embedding', 'is', null), eb('kb_chunks.embedding_model', '!=', cfg.embedding!.model)]))
      .executeTakeFirstOrThrow();
    return { mode: 'embedding', unindexed: Number(row.n) };
  }

  /**
   * Top chunks for a query from active articles. Embeddings when the store
   * has an embedding model and the chunks are indexed with it; otherwise
   * keyword overlap scoring (works for CJK via bigrams).
   */
  async search(storeId: string, query: string, opts: { limit?: number; source?: KbSource; publicOnly?: boolean; keywordOnly?: boolean } = {}): Promise<{ hits: KbHit[]; mode: 'embedding' | 'keyword'; tokens: number; model: string | null }> {
    const limit = opts.limit ?? 5;
    let q = this.db
      .selectFrom('kb_chunks')
      .innerJoin('kb_articles', 'kb_articles.id', 'kb_chunks.article_id')
      .select(['kb_chunks.id', 'kb_chunks.article_id', 'kb_chunks.content', 'kb_chunks.embedding_model', 'kb_articles.title', 'kb_articles.source'])
      .where('kb_chunks.store_id', '=', storeId)
      .where('kb_articles.is_active', '=', 1);
    if (opts.source) q = q.where('kb_articles.source', '=', opts.source);
    if (opts.publicOnly) q = q.where('kb_articles.is_public', '=', 1);
    const chunks = await q.execute();
    if (!chunks.length || !query.trim()) return { hits: [], mode: 'keyword', tokens: 0, model: null };
    const toHit = (c: (typeof chunks)[number], score: number): KbHit => ({
      sourceId: `kb:${c.id}`,
      articleId: c.article_id,
      title: c.title,
      source: c.source as KbSource,
      content: c.content,
      score: Math.round(score * 1000) / 1000,
    });
    const keyword = (pool: typeof chunks) => {
      // IDF-weighted overlap, normalised to 0..1 by the best hit.
      const qt = [...new Set(tokens(query))];
      if (!qt.length || !pool.length) return [] as Array<{ c: (typeof chunks)[number]; s: number }>;
      const docs = pool.map((c) => ({ c, t: new Set(tokens(c.content)) }));
      const df = new Map(qt.map((t) => [t, docs.filter((d) => d.t.has(t)).length]));
      const scored = docs
        .map(({ c, t }) => {
          let sc = 0;
          for (const term of qt) if (t.has(term)) sc += Math.log(1 + docs.length / (df.get(term) || 1));
          return { c, s: sc / Math.max(1, Math.sqrt(t.size)) };
        })
        .filter((x) => x.s > 0);
      const best = Math.max(0, ...scored.map((x) => x.s));
      return scored.map((x) => ({ c: x.c, s: best ? x.s / best : 0 }));
    };
    // keywordOnly: callers that promise "no model call" (the Copilot panel) never embed the query.
    const cfg = opts.keywordOnly ? null : await this.ai.config(storeId);
    const model = cfg?.embedding?.model;
    const stored = model ? await this.vectors(storeId, model) : new Map<string, { v: Float32Array; norm: number }>();
    const embedded = chunks.filter((c) => stored.has(c.id));
    if (cfg?.embedding && embedded.length && !(await this.ai.spend(storeId)).exceeded) {
      try {
        // Query path: short timeout, no retries — a hung embedding endpoint must
        // degrade to keyword search in seconds, not block for ~3×60s. Indexing
        // (background job) keeps the long timeout + retries.
        const { vectors, tokens: t } = await embed(cfg.embedding, [query.slice(0, 4000)], { timeoutMs: 5_000, attempts: 1 });
        const qv = vectors[0]!;
        const qn = Math.sqrt(qv.reduce((a, x) => a + x * x, 0));
        const semantic = embedded.map((c) => ({ c, s: cosineCached(qv, qn, stored.get(c.id)!) })).filter((x) => x.s > 0.2);
        // Chunks not embedded yet (synced before the model was set, or still indexing) are not dropped:
        // they compete with keyword scores, damped so a semantic match wins a tie.
        const missing = chunks.filter((c) => !stored.has(c.id));
        const fallback = keyword(missing).map((x) => ({ c: x.c, s: x.s * 0.6 }));
        const merged = [...semantic, ...fallback].sort((a, b) => b.s - a.s).slice(0, limit);
        return { hits: merged.map((x) => toHit(x.c, x.s)), mode: 'embedding', tokens: t, model: model ?? null };
      } catch (e) {
        this.logger.warn(`Embedding search failed, using keywords: ${e instanceof Error ? e.message : e}`);
      }
    }
    const hits = keyword(chunks).sort((a, b) => b.s - a.s).slice(0, limit);
    return { hits: hits.map((x) => toHit(x.c, x.s)), mode: 'keyword', tokens: 0, model: null };
  }

  /**
   * Parsed embeddings of a store's chunks, cached in memory. The cache key is
   * a cheap stamp of the knowledge base (article count, last index and edit
   * times), so any change reloads it; otherwise searches never re-read or
   * re-parse vectors.
   */
  private readonly vectorCache = new Map<string, { stamp: string; vectors: Map<string, { v: Float32Array; norm: number }> }>();

  private async vectors(storeId: string, model: string) {
    const st = await this.db
      .selectFrom('kb_articles')
      .select([(eb) => eb.fn.countAll<number>().as('n'), (eb) => eb.fn.max('indexed_at').as('i'), (eb) => eb.fn.max('updated_at').as('u')])
      .where('store_id', '=', storeId)
      .executeTakeFirstOrThrow();
    const stamp = `${model}|${st.n}|${st.i ? new Date(st.i as Date).getTime() : 0}|${st.u ? new Date(st.u as Date).getTime() : 0}`;
    const hit = this.vectorCache.get(storeId);
    if (hit?.stamp === stamp) return hit.vectors;
    const rows = await this.db.selectFrom('kb_chunks').select(['id', 'embedding']).where('store_id', '=', storeId).where('embedding_model', '=', model).where('embedding', 'is not', null).execute();
    const vectors = new Map<string, { v: Float32Array; norm: number }>();
    for (const r of rows) {
      try {
        const v = Float32Array.from(JSON.parse(r.embedding!) as number[]);
        let sq = 0;
        for (const x of v) sq += x * x;
        vectors.set(r.id, { v, norm: Math.sqrt(sq) });
      } catch {
        /* a broken vector is treated as not indexed */
      }
    }
    if (this.vectorCache.size > 50) this.vectorCache.delete(this.vectorCache.keys().next().value!);
    this.vectorCache.set(storeId, { stamp, vectors });
    return vectors;
  }

  /** Product catalog from a store connection → knowledge entries (source = product). */
  async syncProducts(storeId: string, connectionId: string, products: NormalizedProduct[], done: boolean, seen: Set<string>) {
    const system: Actor = { kind: 'system', id: 'system', name: 'product sync', userId: null, permissions: ['*'], ip: null };
    for (const p of products) {
      const ref = `${connectionId}:${p.externalId}`.slice(0, 191);
      const lines = [
        p.description,
        p.vendor ? `Brand: ${p.vendor}` : '',
        p.type ? `Type: ${p.type}` : '',
        p.url ? `Link: ${p.url}` : '',
        p.variants.length
          ? `Variants:\n${p.variants.map((v) => `- ${v.title}${v.sku ? ` (SKU ${v.sku})` : ''}${v.price ? `: ${v.price}` : ''}${v.inventory !== null ? `, ${v.inventory > 0 ? `${v.inventory} in stock` : 'out of stock'}` : ''}`).join('\n')}`
          : '',
      ].filter(Boolean);
      const body = lines.join('\n\n');
      const existing = await this.db.selectFrom('kb_articles').selectAll().where('store_id', '=', storeId).where('source', '=', 'product').where('external_ref', '=', ref).executeTakeFirst();
      if (!existing) await this.create(system, { storeId, title: p.title, body, source: 'product', externalRef: ref });
      else if (existing.title !== p.title || existing.body !== body) await this.update(system, existing.id, { title: p.title, body });
    }
    if (done) {
      // Products no longer in the store are switched off, not deleted (AiRun may cite them).
      const rows = await this.db.selectFrom('kb_articles').select(['id', 'external_ref']).where('store_id', '=', storeId).where('source', '=', 'product').where('external_ref', 'like', `${connectionId}:%`).where('is_active', '=', 1).execute();
      const gone = rows.filter((r) => !seen.has(r.external_ref!.slice(connectionId.length + 1))).map((r) => r.id);
      if (gone.length) await this.db.updateTable('kb_articles').set({ is_active: 0, updated_at: new Date() }).where('id', 'in', gone).execute();
    }
  }
}
