import express from 'express';
import { clientIp } from '../auth/actor.js';
import { ApiError } from '../common/errors.js';
import type { RateLimiter } from '../common/rate-limiter.js';
import { isBot, normLang, type HelpCenterService, type PublicArticle } from './help.service.js';
import { escapeHtml as e, renderMarkdown } from './markdown.js';

type Store = Awaited<ReturnType<HelpCenterService['publicStore']>>;

const TEXT = {
  en: {
    search: 'Search articles',
    searchButton: 'Search',
    results: (n: number, q: string) => `${n} result${n === 1 ? '' : 's'} for “${q}”`,
    none: 'No articles match. Try other words, or contact us.',
    empty: 'No articles yet.',
    other: 'More articles',
    home: 'All articles',
    updated: 'Updated',
    helpful: 'Was this article helpful?',
    yes: 'Yes',
    no: 'No',
    thanks: 'Thanks for your feedback.',
    contact: 'Still need help? Contact us',
    related: 'Related articles',
    notFound: 'This page does not exist.',
    powered: 'Powered by ChatHound',
  },
  zh: {
    search: '搜索帮助文章',
    searchButton: '搜索',
    results: (n: number, q: string) => `“${q}”共 ${n} 条结果`,
    none: '没有找到相关文章，换个说法试试，或联系我们。',
    empty: '还没有文章。',
    other: '其他文章',
    home: '全部文章',
    updated: '更新于',
    helpful: '这篇文章有帮助吗？',
    yes: '有帮助',
    no: '没帮助',
    thanks: '感谢反馈。',
    contact: '还没解决？联系我们',
    related: '相关文章',
    notFound: '页面不存在。',
    powered: '由 ChatHound 提供',
  },
};

function t(store: Pick<Store, 'language'>) {
  return store.language?.toLowerCase().startsWith('zh') ? TEXT.zh : TEXT.en;
}

/** "de" → "Deutsch" (in the language itself), falling back to the code. */
function languageName(code: string) {
  try {
    const name = new Intl.DisplayNames([code], { type: 'language' }).of(code);
    return name ? name.charAt(0).toUpperCase() + name.slice(1) : code;
  } catch {
    return code;
  }
}

/** Links to the other languages the help center has articles in. */
function languageSwitch(store: Store, current: string | null, languages: string[]) {
  const options = [...new Set([...(normLang(store.language) ? [normLang(store.language)!] : []), ...languages])];
  if (options.length < 2) return '';
  const base = (l: string | null) => (l ?? '').split('-')[0];
  return `<nav class="langs">${options
    .map((l) => (base(l) === base(current) ? `<b>${e(languageName(l))}</b>` : `<a href="/help/${e(store.slug)}?lang=${e(l)}" hreflang="${e(l)}">${e(languageName(l))}</a>`))
    .join(' · ')}</nav>`;
}

const CSS = `
:root{--brand:#4f46e5}
*{box-sizing:border-box}
body{margin:0;font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"PingFang SC","Microsoft YaHei",sans-serif;color:#1f2937;background:#f8fafc}
a{color:var(--brand)}
header{background:var(--brand);color:#fff;padding:28px 20px 56px}
header .in{max-width:820px;margin:0 auto}
main{max-width:860px;margin:0 auto}
header a.home{color:#fff;text-decoration:none;font-weight:600;font-size:20px}
header p{margin:6px 0 0;opacity:.9}
nav.langs{max-width:820px;margin:10px auto 0;padding:0 20px;font-size:13px;color:#64748b}nav.langs a{color:inherit}
form.search{display:flex;gap:8px;max-width:860px;margin:-28px auto 0;padding:0 20px}
form.search input{flex:1;padding:14px 16px;border:1px solid #e5e7eb;border-radius:10px;font-size:16px;box-shadow:0 4px 14px rgba(0,0,0,.08)}
form.search button{padding:0 20px;border:0;border-radius:10px;background:#111827;color:#fff;font-size:15px;cursor:pointer}
main{padding:28px 20px 40px}
section{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:18px 22px;margin-bottom:18px}
section h2{margin:0 0 10px;font-size:17px}
ul.list{list-style:none;margin:0;padding:0}
ul.list li{padding:9px 0;border-top:1px solid #f1f5f9}
ul.list li:first-child{border-top:0}
ul.list a{text-decoration:none;font-weight:500}
ul.list small{display:block;color:#6b7280;font-size:14px}
article{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:26px 30px}
article h1{margin:0 0 4px;font-size:26px;line-height:1.3}
article .meta{color:#6b7280;font-size:14px;margin-bottom:18px}
article img{max-width:100%;height:auto;border-radius:8px}
article pre{background:#f3f4f6;padding:12px;border-radius:8px;overflow:auto}
article blockquote{margin:0;padding:4px 14px;border-left:3px solid #e5e7eb;color:#4b5563}
.crumb{font-size:14px;margin-bottom:12px}
.vote{margin-top:26px;padding-top:18px;border-top:1px solid #f1f5f9;display:flex;gap:10px;align-items:center;flex-wrap:wrap}
.vote button{padding:6px 16px;border:1px solid #d1d5db;background:#fff;border-radius:8px;cursor:pointer;font-size:14px}
.note{color:#6b7280}
.contact{display:inline-block;margin-top:6px}
footer{text-align:center;color:#9ca3af;font-size:13px;padding:10px 0 30px}
@media (max-width:600px){article{padding:20px}}
`;

function layout(store: Store, title: string, body: string, opts: { q?: string; description?: string; canonical?: string; jsonLd?: unknown; noindex?: boolean; lang?: string | null; langParam?: string | null } = {}) {
  const tx = t(store);
  const brand = /^#[0-9a-fA-F]{6}$/.test(store.color) ? store.color : '#4f46e5';
  const lang = opts.lang ?? (store.language?.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en');
  return `<!DOCTYPE html>
<html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${e(title)}</title>${opts.description ? `<meta name="description" content="${e(opts.description)}">` : ''}${opts.canonical ? `<link rel="canonical" href="${e(opts.canonical)}">` : ''}${opts.noindex ? '<meta name="robots" content="noindex">' : ''}${opts.jsonLd ? `<script type="application/ld+json">${JSON.stringify(opts.jsonLd).replace(/</g, '\\u003c')}</script>` : ''}
<style>${CSS.replace('--brand:#4f46e5', `--brand:${brand}`)}</style></head>
<body><header><div class="in"><a class="home" href="/help/${e(store.slug)}">${e(store.title)}</a>${store.intro ? `<p>${e(store.intro)}</p>` : ''}</div></header>
<form class="search" action="/help/${e(store.slug)}" method="get" role="search"><input type="search" name="q" value="${e(opts.q ?? '')}" placeholder="${e(tx.search)}" aria-label="${e(tx.search)}" maxlength="300">${opts.langParam ? `<input type="hidden" name="lang" value="${e(opts.langParam)}">` : ''}<button type="submit">${e(tx.searchButton)}</button></form>
<main>${body}${store.contactUrl ? `<p><a class="contact" href="${e(store.contactUrl)}" rel="noopener">${e(tx.contact)} →</a></p>` : ''}</main>
<footer>${e(tx.powered)}</footer></body></html>`;
}

function list(store: Store, articles: PublicArticle[]) {
  return `<ul class="list">${articles.map((a) => `<li><a href="/help/${e(store.slug)}/a/${e(a.slug)}">${e(a.title)}</a>${a.excerpt ? `<small>${e(a.excerpt)}</small>` : ''}</li>`).join('')}</ul>`;
}

function date(d: Date | string, lang: string) {
  try {
    return new Date(d).toLocaleDateString(lang.startsWith('zh') ? 'zh-CN' : 'en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
}

function send(res: express.Response, status: number, html: string, cache = true) {
  res.status(status).setHeader('Content-Type', 'text/html; charset=utf-8');
  // Pages change when articles do; let browsers and proxies keep them briefly.
  // Search results are not kept: each search is counted, and new articles show at once.
  res.setHeader('Cache-Control', status === 200 && cache ? 'public, max-age=60' : 'no-store');
  res.end(html);
}

/** Public help center pages at /help/:slug (plain HTML, no scripts). */
export function helpCenterRouter(help: HelpCenterService, limiter: RateLimiter, publicUrl: string) {
  const url = (path: string) => `${publicUrl}${path}`;
  const router = express.Router({ caseSensitive: false, strict: false });
  router.use(express.urlencoded({ extended: false, limit: '4kb' }));

  const notFoundPage = (res: express.Response) =>
    send(res, 404, `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Not found</title><style>${CSS}</style></head><body><main><section><p>${e(TEXT.en.notFound)}</p></section></main></body></html>`);

  const wrap = (fn: (req: express.Request, res: express.Response) => Promise<void>) => (req: express.Request, res: express.Response, next: express.NextFunction) =>
    fn(req, res).catch((err) => {
      if (err instanceof ApiError && err.getStatus() === 404) return notFoundPage(res);
      if (err instanceof ApiError && err.getStatus() === 429) return send(res, 429, '<!DOCTYPE html><p>Too many requests, try again in a minute.</p>');
      next(err);
    });

  router.get(
    '/:slug/sitemap.xml',
    wrap(async (req, res) => {
      const store = await help.publicStore(String(req.params.slug).toLowerCase());
      const rows = await help.sitemap(store.id);
      const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      const entries = [
        `<url><loc>${x(url(`/help/${store.slug}`))}</loc></url>`,
        ...rows.map((r) => `<url><loc>${x(url(`/help/${store.slug}/a/${r.slug}`))}</loc><lastmod>${new Date(r.updated_at).toISOString().slice(0, 10)}</lastmod></url>`),
      ];
      res.status(200).setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=600');
      res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries.join('')}</urlset>\n`);
    }),
  );

  router.get(
    '/:slug',
    wrap(async (req, res) => {
      const store = await help.publicStore(String(req.params.slug).toLowerCase());
      const tx = t(store);
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 300) : '';
      const langParam = normLang(req.query.lang);
      const lang = langParam ?? normLang(store.language);
      if (q) {
        await limiter.enforce(`help-search:${clientIp(req)}`, 60, 60_000, 'searches');
        const results = await help.search(store.id, q, 20, lang);
        if (!isBot(req.get('user-agent'))) {
          await help.count(store.id, null, 'help', 'searches');
          if (!results.length) await help.recordMiss(store.id, q);
        }
        const body = `<section><h2>${e(tx.results(results.length, q))}</h2>${results.length ? list(store, results) : `<p class="note">${e(tx.none)}</p>`}</section><p><a href="/help/${e(store.slug)}">← ${e(tx.home)}</a></p>`;
        return send(res, 200, layout(store, `${q} · ${store.title}`, body, { q, noindex: true, langParam }), false);
      }
      const [groups, languages] = await Promise.all([help.catalog(store.id, lang), help.languages(store.id)]);
      const body = languageSwitch(store, lang, languages) + (groups.length
        ? groups.map((g) => `<section><h2>${e(g.category ?? tx.other)}</h2>${list(store, g.articles)}</section>`).join('')
        : `<section><p class="note">${e(tx.empty)}</p></section>`);
      const canonical = url(`/help/${store.slug}${langParam ? `?lang=${langParam}` : ''}`);
      send(res, 200, layout(store, store.title, body, { description: store.intro || undefined, canonical, langParam, ...(langParam && { lang: langParam }) }));
    }),
  );

  router.get(
    '/:slug/a/:article',
    wrap(async (req, res) => {
      const store = await help.publicStore(String(req.params.slug).toLowerCase());
      const tx = t(store);
      const a = await help.article(store.id, { slug: String(req.params.article).toLowerCase() });
      const voted = req.query.voted === '1';
      if (!voted && !isBot(req.get('user-agent'))) await help.count(store.id, a.id, 'help', 'views');
      const related = await help.related(store.id, a.id, a.category, 5, a.language);
      const vote = voted
        ? `<div class="vote"><span class="note">${e(tx.thanks)}</span></div>`
        : `<form class="vote" method="post" action="/help/${e(store.slug)}/a/${e(a.slug)}/vote"><span>${e(tx.helpful)}</span><button name="helpful" value="1">${e(tx.yes)}</button><button name="helpful" value="0">${e(tx.no)}</button></form>`;
      const body = `<div class="crumb"><a href="/help/${e(store.slug)}">${e(tx.home)}</a>${a.category ? ` › ${e(a.category)}` : ''}</div>
<article><h1>${e(a.title)}</h1><div class="meta">${e(tx.updated)} ${e(date(a.updatedAt, store.language))}</div>${renderMarkdown(a.body)}${vote}</article>
${related.length ? `<section style="margin-top:18px"><h2>${e(tx.related)}</h2>${list(store, related)}</section>` : ''}`;
      const canonical = url(`/help/${store.slug}/a/${a.slug}`);
      const jsonLd = {
        '@context': 'https://schema.org',
        '@graph': [
          { '@type': 'Article', ...(a.language && { inLanguage: a.language }), headline: a.title.slice(0, 110), description: a.excerpt, dateModified: new Date(a.updatedAt).toISOString(), mainEntityOfPage: canonical, publisher: { '@type': 'Organization', name: store.title } },
          {
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: store.title, item: url(`/help/${store.slug}`) },
              { '@type': 'ListItem', position: 2, name: a.title, item: canonical },
            ],
          },
        ],
      };
      send(res, 200, layout(store, `${a.title} · ${store.title}`, body, { description: a.excerpt, canonical, jsonLd, ...(a.language && { lang: a.language }) }));
    }),
  );

  router.post(
    '/:slug/a/:article/vote',
    wrap(async (req, res) => {
      const store = await help.publicStore(String(req.params.slug).toLowerCase());
      const a = await help.article(store.id, { slug: String(req.params.article).toLowerCase() });
      // One vote per address per article per hour; extra votes are dropped silently.
      if (await limiter.hit(`help-vote:${clientIp(req)}:${a.id}`, 1, 3600_000)) {
        await help.count(store.id, a.id, 'help', req.body?.helpful === '1' ? 'helpful' : 'unhelpful');
      }
      res.redirect(303, `/help/${store.slug}/a/${a.slug}?voted=1`);
    }),
  );

  return router;
}
