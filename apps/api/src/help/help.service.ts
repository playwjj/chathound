import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { AuditService } from '../audit/audit.service.js';
import type { Actor } from '../auth/actor.js';
import { invalid, notFound } from '../common/errors.js';
import { parseJson } from '../common/json.js';
import { APP_CONFIG, type AppConfig } from '../config.js';
import { DATABASE, type Database } from '../db/database.js';
import { KnowledgeService } from '../knowledge/knowledge.service.js';
import { excerpt } from './markdown.js';

export interface HelpCenterSettings {
  enabled: boolean;
  title: string;
  intro: string;
  color: string;
  /** Where "Contact us" points (the store's contact page); empty hides the link. */
  contactUrl: string;
}

export const DEFAULT_HELP_CENTER: HelpCenterSettings = { enabled: false, title: '', intro: '', color: '#4f46e5', contactUrl: '' };

export type HelpSource = 'help' | 'widget';
/** "zh-CN" → "zh-cn"; anything that is not a language tag → null. */
export function normLang(raw: unknown): string | null {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase().replace('_', '-') : '';
  return /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(v) ? v : null;
}

/**
 * A search term worth keeping for the report, or null. Terms that look like
 * personal data (an email address, an order or phone number) are dropped.
 */
export function missTerm(q: string): string | null {
  const term = q.toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 100);
  if (term.length < 2) return null;
  if (/@|\d{5,}|#\d+|https?:/.test(term)) return null;
  return term;
}

/** Crawlers, link previews and uptime checks: not readers. */
export function isBot(userAgent: string | undefined): boolean {
  if (!userAgent) return true;
  return /bot|crawl|spider|slurp|preview|fetch|monitor|uptime|headless|lighthouse|facebookexternalhit|embedly|curl|wget|python-requests|go-http-client|httpclient|axios|node-fetch|scrapy/i.test(userAgent);
}

export type HelpCounter = 'views' | 'helpful' | 'unhelpful' | 'searches' | 'deflections';

const HELP_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const RESERVED = new Set(['assets', 'static', 'search', 'api', 'v1', 'widget', 'admin']);

export interface PublicArticle {
  id: string;
  slug: string;
  title: string;
  category: string | null;
  excerpt: string;
  updatedAt: Date | string;
}

type ArticleRow = { id: string; slug: string | null; title: string; category: string | null; body: string; updated_at: Date | string };

function publicArticle(a: ArticleRow): PublicArticle {
  return { id: a.id, slug: a.slug!, title: a.title, category: a.category, excerpt: excerpt(a.body), updatedAt: a.updated_at };
}

/** Day bucket (UTC) for the aggregated counters. */
function day(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

/**
 * Public help center: published knowledge articles per store, served as plain
 * HTML pages (help.ts) and to the chat widget, with daily view, vote, search
 * and deflection counters.
 */
@Injectable()
export class HelpCenterService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly kb: KnowledgeService,
    private readonly audit: AuditService,
  ) {}

  url(slug: string | null) {
    return slug ? `${this.cfg.publicUrl}/help/${slug}` : null;
  }

  async settings(storeId: string) {
    const s = await this.db.selectFrom('stores').select(['id', 'name', 'help_slug', 'help_center']).where('id', '=', storeId).executeTakeFirst();
    if (!s) throw notFound('Store');
    const settings = { ...DEFAULT_HELP_CENTER, ...parseJson<Partial<HelpCenterSettings>>(s.help_center, {}) };
    const published = await this.db
      .selectFrom('kb_articles')
      .select((eb) => eb.fn.countAll<number>().as('n'))
      .where('store_id', '=', storeId)
      .where('is_public', '=', 1)
      .where('is_active', '=', 1)
      .executeTakeFirstOrThrow();
    return { storeId, slug: s.help_slug, ...settings, displayTitle: settings.title || s.name, url: settings.enabled ? this.url(s.help_slug) : null, publishedArticles: Number(published.n) };
  }

  async updateSettings(actor: Actor, storeId: string, dto: Partial<HelpCenterSettings> & { slug?: string }) {
    const s = await this.db.selectFrom('stores').select(['help_slug', 'help_center']).where('id', '=', storeId).executeTakeFirst();
    if (!s) throw notFound('Store');
    let slug = s.help_slug;
    if (dto.slug !== undefined && dto.slug !== slug) {
      const wanted = dto.slug.trim().toLowerCase();
      if (!HELP_SLUG_RE.test(wanted) || RESERVED.has(wanted)) throw invalid('Address: 3-64 lowercase letters, digits and dashes');
      const taken = await this.db.selectFrom('stores').select('id').where('help_slug', '=', wanted).where('id', '!=', storeId).executeTakeFirst();
      if (taken) throw invalid('Another store already uses this address');
      slug = wanted;
    }
    if (dto.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(dto.color)) throw invalid('Color is #rrggbb');
    if (dto.contactUrl && !/^https?:\/\//i.test(dto.contactUrl)) throw invalid('Contact link must start with http:// or https://');
    const current = { ...DEFAULT_HELP_CENTER, ...parseJson<Partial<HelpCenterSettings>>(s.help_center, {}) };
    const next: HelpCenterSettings = {
      enabled: dto.enabled ?? current.enabled,
      title: (dto.title ?? current.title).trim().slice(0, 120),
      intro: (dto.intro ?? current.intro).trim().slice(0, 500),
      color: dto.color ?? current.color,
      contactUrl: (dto.contactUrl ?? current.contactUrl).trim(),
    };
    if (next.enabled && !slug) throw invalid('Choose an address before turning the help center on');
    await this.db.updateTable('stores').set({ help_slug: slug, help_center: JSON.stringify(next), updated_at: new Date() }).where('id', '=', storeId).execute();
    await this.audit.record(actor, { action: 'help_center.updated', entityType: 'store', entityId: storeId, changes: { ...dto } });
    return this.settings(storeId);
  }

  /** The store behind a public help center address, or 404 when unknown or switched off. */
  async publicStore(slug: string) {
    const s = await this.db.selectFrom('stores').select(['id', 'name', 'default_language', 'help_slug', 'help_center', 'archived_at']).where('help_slug', '=', slug).executeTakeFirst();
    const settings = { ...DEFAULT_HELP_CENTER, ...parseJson<Partial<HelpCenterSettings>>(s?.help_center ?? null, {}) };
    if (!s || s.archived_at || !settings.enabled) throw notFound('Help center');
    return { id: s.id, slug: s.help_slug!, language: s.default_language, ...settings, title: settings.title || s.name };
  }

  /** Published articles; with a language, those in it (or its base language) and those for any language. */
  private published(storeId: string, lang?: string | null) {
    let q = this.db.selectFrom('kb_articles').where('store_id', '=', storeId).where('is_public', '=', 1).where('is_active', '=', 1).where('slug', 'is not', null);
    const l = normLang(lang);
    if (l) {
      const baseLang = l.split('-')[0]!;
      q = q.where((eb) => eb.or([eb('language', 'is', null), eb('language', '=', l), eb('language', '=', baseLang), eb('language', 'like', `${baseLang}-%`)]));
    }
    return q;
  }

  /** Languages with published articles (for the help center's language switch). */
  async languages(storeId: string): Promise<string[]> {
    const rows = await this.published(storeId).select('language').distinct().where('language', 'is not', null).execute();
    return rows.map((r) => r.language!).sort();
  }

  /** All published articles, grouped by category (uncategorised last), most viewed first within a group. */
  async catalog(storeId: string, lang?: string | null) {
    let rows = await this.published(storeId, lang).select(['id', 'slug', 'title', 'category', 'body', 'updated_at']).orderBy('title').limit(1000).execute();
    // Nothing in that language: show everything rather than an empty page.
    if (!rows.length && lang) rows = await this.published(storeId).select(['id', 'slug', 'title', 'category', 'body', 'updated_at']).orderBy('title').limit(1000).execute();
    const views = await this.viewCounts(storeId, rows.map((r) => r.id));
    const groups = new Map<string, PublicArticle[]>();
    for (const r of rows.sort((a, b) => (views.get(b.id) ?? 0) - (views.get(a.id) ?? 0))) {
      const key = r.category ?? '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(publicArticle(r));
    }
    return [...groups.entries()].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b))).map(([category, articles]) => ({ category: category || null, articles }));
  }

  /** Most viewed in the last 30 days (for the widget's "popular" list before the visitor types). */
  async popular(storeId: string, limit = 5, lang?: string | null) {
    let rows = await this.published(storeId, lang).select(['id', 'slug', 'title', 'category', 'body', 'updated_at']).limit(500).execute();
    if (!rows.length && lang) rows = await this.published(storeId).select(['id', 'slug', 'title', 'category', 'body', 'updated_at']).limit(500).execute();
    const views = await this.viewCounts(storeId, rows.map((r) => r.id));
    return rows
      .sort((a, b) => (views.get(b.id) ?? 0) - (views.get(a.id) ?? 0) || a.title.localeCompare(b.title))
      .slice(0, limit)
      .map(publicArticle);
  }

  private async viewCounts(storeId: string, ids: string[]) {
    if (!ids.length) return new Map<string, number>();
    const since = day(new Date(Date.now() - 30 * 86400_000));
    const rows = await this.db
      .selectFrom('help_stats')
      .select(['article_id', (eb) => eb.fn.sum<number>('views').as('n')])
      .where('store_id', '=', storeId)
      .where('day', '>=', since)
      .where('article_id', '!=', '')
      .groupBy('article_id')
      .execute();
    return new Map(rows.map((r) => [r.article_id, Number(r.n)]));
  }

  /** Published articles matching a query (same retrieval as the AI, restricted to public articles). */
  async search(storeId: string, q: string, limit = 8, lang?: string | null): Promise<PublicArticle[]> {
    if (lang) {
      const inLang = await this.searchIn(storeId, q, limit, lang);
      return inLang.length ? inLang : this.searchIn(storeId, q, limit, null);
    }
    return this.searchIn(storeId, q, limit, null);
  }

  private async searchIn(storeId: string, q: string, limit: number, lang: string | null): Promise<PublicArticle[]> {
    const query = q.trim().slice(0, 300);
    if (!query) return [];
    const { hits } = await this.kb.search(storeId, query, { limit: limit * 3, publicOnly: true });
    const ids = [...new Set(hits.map((h) => h.articleId))].slice(0, limit);
    let rows: ArticleRow[] = ids.length
      ? await this.published(storeId, lang).select(['id', 'slug', 'title', 'category', 'body', 'updated_at']).where('id', 'in', ids).execute()
      : [];
    rows = ids.map((id) => rows.find((r) => r.id === id)).filter((r): r is NonNullable<typeof r> => !!r);
    // Retrieval needs whole words; a title prefix ("retu") should still find "Returns".
    if (rows.length < limit && query.length >= 2) {
      const like = `%${query.replace(/[%_\\]/g, '\\$&')}%`;
      const more = await this.published(storeId, lang)
        .select(['id', 'slug', 'title', 'category', 'body', 'updated_at'])
        .where('title', 'like', like)
        .limit(limit)
        .execute();
      for (const r of more) if (rows.length < limit && !rows.some((x) => x.id === r.id)) rows.push(r);
    }
    return rows.map(publicArticle);
  }

  async article(storeId: string, ref: { slug?: string; id?: string }) {
    let q = this.published(storeId).select(['id', 'slug', 'title', 'category', 'body', 'updated_at', 'language']);
    q = ref.id ? q.where('id', '=', ref.id) : q.where('slug', '=', ref.slug ?? '');
    const a = await q.executeTakeFirst();
    if (!a) throw notFound('Article');
    return { ...publicArticle(a), body: a.body, language: a.language ?? null };
  }

  /** Other published articles in the same category. */
  async related(storeId: string, articleId: string, category: string | null, limit = 5, lang?: string | null) {
    let q = this.published(storeId, lang).select(['id', 'slug', 'title', 'category', 'body', 'updated_at']).where('id', '!=', articleId);
    q = category ? q.where('category', '=', category) : q.where('category', 'is', null);
    return (await q.orderBy('title').limit(limit).execute()).map(publicArticle);
  }

  async count(storeId: string, articleId: string | null, source: HelpSource, counter: HelpCounter, now = new Date()) {
    await this.db
      .insertInto('help_stats')
      .values({ store_id: storeId, article_id: articleId ?? '', day: day(now), source, [counter]: 1 })
      .onDuplicateKeyUpdate({ [counter]: sql`${sql.ref(counter)} + 1` })
      .execute();
  }

  /** Count a search that found nothing (term only). */
  async recordMiss(storeId: string, q: string, now = new Date()) {
    const term = missTerm(q);
    if (!term) return;
    await this.db
      .insertInto('help_search_misses')
      .values({ store_id: storeId, day: day(now), term, searches: 1 })
      .onDuplicateKeyUpdate({ searches: sql`searches + 1` })
      .execute();
  }

  /** Every published article, for the sitemap. */
  async sitemap(storeId: string) {
    return this.published(storeId).select(['slug', 'updated_at']).orderBy('updated_at', 'desc').limit(5000).execute();
  }

  /** Help center report: totals, by source, per article (with helpfulness), for a date range. */
  async report(storeIds: string[] | null, storeId: string | undefined, from: Date, to: Date) {
    let q = this.db.selectFrom('help_stats').where('day', '>=', day(from)).where('day', '<=', day(to));
    if (storeId) q = q.where('store_id', '=', storeId);
    else if (storeIds) q = q.where('store_id', 'in', storeIds.length ? storeIds : ['-']);
    const sums = (eb: any) => [
      eb.fn.sum('views').as('views'),
      eb.fn.sum('helpful').as('helpful'),
      eb.fn.sum('unhelpful').as('unhelpful'),
      eb.fn.sum('searches').as('searches'),
      eb.fn.sum('deflections').as('deflections'),
    ];
    const num = (r: any) => ({ views: Number(r?.views ?? 0), helpful: Number(r?.helpful ?? 0), unhelpful: Number(r?.unhelpful ?? 0), searches: Number(r?.searches ?? 0), deflections: Number(r?.deflections ?? 0) });
    const [total, bySource, byArticle] = await Promise.all([
      q.select(sums).executeTakeFirst(),
      q.select((eb) => ['source', ...sums(eb)]).groupBy('source').execute(),
      q
        .where('article_id', '!=', '')
        .select((eb) => ['article_id', ...sums(eb)])
        .groupBy('article_id')
        .orderBy(sql`SUM(views)`, 'desc')
        .limit(50)
        .execute(),
    ]);
    let mq = this.db.selectFrom('help_search_misses').where('day', '>=', day(from)).where('day', '<=', day(to));
    if (storeId) mq = mq.where('store_id', '=', storeId);
    else if (storeIds) mq = mq.where('store_id', 'in', storeIds.length ? storeIds : ['-']);
    const misses = await mq
      .select((eb) => ['term', 'store_id', eb.fn.sum<number>('searches').as('searches'), eb.fn.max('day').as('lastDay')])
      .groupBy(['store_id', 'term'])
      .orderBy(sql`SUM(searches)`, 'desc')
      .limit(30)
      .execute();
    const ids = byArticle.map((r: any) => r.article_id as string);
    const titles = ids.length ? await this.db.selectFrom('kb_articles').select(['id', 'title', 'store_id']).where('id', 'in', ids).execute() : [];
    return {
      totals: num(total),
      bySource: Object.fromEntries(bySource.map((r: any) => [r.source, num(r)])),
      /** Searches that found nothing: what to write next. */
      misses: misses.map((m) => ({ term: m.term, storeId: m.store_id, searches: Number(m.searches), lastDay: m.lastDay })),
      articles: byArticle.map((r: any) => {
        const n = num(r);
        const votes = n.helpful + n.unhelpful;
        const t = titles.find((x) => x.id === r.article_id);
        return { articleId: r.article_id, storeId: t?.store_id ?? null, title: t?.title ?? '(deleted)', ...n, helpfulRate: votes ? Math.round((n.helpful / votes) * 100) / 100 : null };
      }),
    };
  }
}
