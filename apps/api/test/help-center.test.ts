import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { excerpt, renderMarkdown } from '../src/help/markdown.js';
import { slugify } from '../src/knowledge/knowledge.service.js';
import { Client, drain, resetDatabase, startApp, testEnv } from './helpers.js';
import { installFakes } from './fakes.js';

testEnv();

describe('markdown and slugs', () => {
  it('renders a safe subset and drops raw HTML and unsafe links', () => {
    const html = renderMarkdown('# Returns\n\nWe accept **unopened** items within *30 days*.\n\n- Pack it\n- Ship it\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1)) [ok](https://shop.test/returns) ![p](data:image/png;base64,AA)');
    assert.match(html, /<h2>Returns<\/h2>/);
    assert.match(html, /<strong>unopened<\/strong>/);
    assert.match(html, /<em>30 days<\/em>/);
    assert.match(html, /<ul><li>Pack it<\/li><li>Ship it<\/li><\/ul>/);
    assert.doesNotMatch(html, /<script/);
    assert.match(html, /&lt;script&gt;/);
    assert.doesNotMatch(html, /javascript:/);
    assert.doesNotMatch(html, /<img/);
    assert.match(html, /<a href="https:\/\/shop.test\/returns" rel="noopener nofollow" target="_blank">ok<\/a>/);
    assert.equal(excerpt('## Title\n\nSome **bold** [link](https://x.test) text.'), 'Title Some bold link text.');
    const rel = renderMarkdown('[Shipping](shipping-times) [Top](#top) [Home](/help/hound) [bad](java:script) [up](../x)');
    assert.match(rel, /<a href="shipping-times">Shipping<\/a>/);
    assert.match(rel, /<a href="#top">Top<\/a>/);
    assert.match(rel, /<a href="\/help\/hound">Home<\/a>/);
    assert.doesNotMatch(rel, /java:script|\.\.\/x/);
  });

  it('slugs from titles, id fallback for CJK', () => {
    assert.equal(slugify('Return & Exchange Policy!', '01ABCDEFGHJKMNPQRSTVWXYZ12'), 'return-exchange-policy');
    assert.equal(slugify('Crème brûlée care', '01ABCDEFGHJKMNPQRSTVWXYZ12'), 'creme-brulee-care');
    assert.equal(slugify('退货政策', '01ABCDEFGHJKMNPQRSTVWXYZ12'), 'a-tvwxyz12');
  });
});

describe('public help center and widget self-service', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let widget: any;
  let returns: any;
  let internal: any;

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = installFakes();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Hound Outfitters' })).body.id;
    widget = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'widget', name: 'Chat' })).body;
    returns = (await c.post('/v1/kb/articles', { storeId, title: 'Returns and exchanges', body: 'Return unworn items within **30 days** for a full refund.\n\nExchanges ship free.', isPublic: true, category: 'Orders' })).body;
    internal = (await c.post('/v1/kb/articles', { storeId, title: 'Refund escalation (internal)', body: 'Refunds over $200 need a manager. Returns desk extension 42.' })).body;
    await c.post('/v1/kb/articles', { storeId, title: 'Shipping times', body: 'Orders ship within 2 business days.', isPublic: true, category: 'Shipping' });
    await drain(app);
  });
  after(async () => {
    await app?.close();
  });

  it('publishing gives an article a unique slug; filters by published', async () => {
    assert.equal(returns.isPublic, true);
    assert.equal(returns.slug, 'returns-and-exchanges');
    assert.equal(returns.category, 'Orders');
    assert.equal(internal.isPublic, false);
    assert.equal(internal.slug, null);
    const dup = await c.post('/v1/kb/articles', { storeId, title: 'Returns and exchanges', body: 'Same title', isPublic: true });
    assert.equal(dup.body.slug, 'returns-and-exchanges-2');
    await c.del(`/v1/kb/articles/${dup.body.id}`);
    assert.equal((await c.patch(`/v1/kb/articles/${internal.id}`, { slug: 'Bad Slug' })).status, 422);
    assert.equal((await c.patch(`/v1/kb/articles/${internal.id}`, { slug: 'returns-and-exchanges' })).status, 422);
    const pub = await c.get(`/v1/kb/articles?storeId=${storeId}&public=1`);
    assert.deepEqual(pub.body.data.map((a: any) => a.title).sort(), ['Returns and exchanges', 'Shipping times']);
  });

  it('the help center is off until an address is chosen and it is turned on', async () => {
    assert.equal((await c.get(`/v1/help-center?storeId=${storeId}`)).body.enabled, false);
    assert.equal((await c.put(`/v1/help-center?storeId=${storeId}`, { enabled: true })).status, 422);
    assert.equal((await c.put(`/v1/help-center?storeId=${storeId}`, { slug: 'v1' })).status, 422);
    const on = await c.put(`/v1/help-center?storeId=${storeId}`, { slug: 'hound', enabled: true, intro: 'Answers about orders', contactUrl: 'https://hound.test/contact' });
    assert.equal(on.status, 200, JSON.stringify(on.body));
    assert.equal(on.body.url, 'http://help.test/help/hound');
    assert.equal(on.body.publishedArticles, 2);
    assert.equal(on.body.displayTitle, 'Hound Outfitters');
    const other = (await c.post('/v1/stores', { name: 'Other' })).body.id;
    assert.equal((await c.put(`/v1/help-center?storeId=${other}`, { slug: 'hound' })).status, 422);
    assert.equal((await new Client(base).get('/help/other')).status, 404);
  });

  it('serves the home page, article pages and search as HTML without internal articles', async () => {
    const pub = new Client(base);
    const home = await pub.get('/help/hound');
    assert.equal(home.status, 200);
    assert.match(home.headers['content-type'], /text\/html/);
    assert.match(home.body, /Hound Outfitters/);
    assert.match(home.body, /<h2>Orders<\/h2>/);
    assert.match(home.body, /href="\/help\/hound\/a\/returns-and-exchanges"/);
    assert.doesNotMatch(home.body, /internal/i);
    assert.match(home.body, /https:\/\/hound.test\/contact/);

    const page = await pub.get('/help/hound/a/returns-and-exchanges');
    assert.equal(page.status, 200);
    assert.match(page.body, /<h1>Returns and exchanges<\/h1>/);
    assert.match(page.body, /<strong>30 days<\/strong>/);
    assert.match(page.headers['content-security-policy'], /script-src 'self'/);

    const found = await pub.get('/help/hound?q=refund');
    assert.match(found.body, /Returns and exchanges/);
    assert.doesNotMatch(found.body, /escalation/);
    const prefix = await pub.get('/help/hound?q=Ship');
    assert.match(prefix.body, /Shipping times/);
    // Unpublished and unknown articles are not served.
    assert.equal((await pub.get(`/help/hound/a/${internal.slug ?? 'refund-escalation-internal'}`)).status, 404);
    assert.equal((await pub.get('/help/hound/a/nope')).status, 404);
  });

  it('votes once per visitor per article and redirects back', async () => {
    const vote = await fetch(`${base}/help/hound/a/returns-and-exchanges/vote`, { method: 'POST', body: 'helpful=1', headers: { 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    assert.equal(vote.status, 303);
    assert.equal(vote.headers.get('location'), '/help/hound/a/returns-and-exchanges?voted=1');
    await fetch(`${base}/help/hound/a/returns-and-exchanges/vote`, { method: 'POST', body: 'helpful=0', headers: { 'content-type': 'application/x-www-form-urlencoded' }, redirect: 'manual' });
    const thanks = await new Client(base).get('/help/hound/a/returns-and-exchanges?voted=1');
    assert.match(thanks.body, /Thanks for your feedback/);
  });

  it('the widget suggests published articles and counts chats avoided', async () => {
    const w = new Client(base);
    const cfg = await w.get(`/v1/widget/${widget.publicKey}/config`);
    assert.equal(cfg.body.articles, true);
    const popular = await w.get(`/v1/widget/${widget.publicKey}/articles`);
    assert.equal(popular.status, 200);
    assert.equal(popular.body.articles[0].title, 'Returns and exchanges', 'most viewed first');
    const hits = await w.get(`/v1/widget/${widget.publicKey}/articles?q=${encodeURIComponent('can I get a refund')}`);
    assert.deepEqual(hits.body.articles.map((a: any) => a.title), ['Returns and exchanges']);
    const a = await w.get(`/v1/widget/${widget.publicKey}/articles/${returns.id}`);
    assert.match(a.body.html, /<strong>30 days<\/strong>/);
    assert.equal(a.body.url, 'http://help.test/help/hound/a/returns-and-exchanges');
    assert.equal((await w.get(`/v1/widget/${widget.publicKey}/articles/${internal.id}`)).status, 404);
    assert.equal((await w.post(`/v1/widget/${widget.publicKey}/articles/${returns.id}/feedback`, { helpful: true })).status, 204);

    const report = (await c.get(`/v1/help-center/report?storeId=${storeId}`)).body;
    assert.equal(report.totals.deflections, 1);
    assert.equal(report.bySource.widget.views, 1);
    assert.equal(report.bySource.help.views, 1);
    assert.equal(report.bySource.help.searches, 2);
    const row = report.articles.find((r: any) => r.articleId === returns.id);
    assert.equal(row.helpful, 2);
    assert.equal(row.unhelpful, 0, 'second vote from the same address dropped');
    assert.equal(row.helpfulRate, 1);

    // Turned off per widget: no suggestions, endpoints 404.
    await c.patch(`/v1/channels/${widget.id}`, { settings: { articleSuggestions: false } });
    assert.equal((await w.get(`/v1/widget/${widget.publicKey}/config`)).body.articles, false);
    assert.equal((await w.get(`/v1/widget/${widget.publicKey}/articles`)).status, 404);
  });

  it('records searches that find nothing (term only, no personal data) and skips bots', async () => {
    const pub = new Client(base);
    await pub.get('/help/hound?q=Gift%20Cards');
    await pub.get('/help/hound?q=gift%20cards');
    await pub.get('/help/hound?q=ann%40example.com');
    await pub.get('/help/hound?q=order%20123456789');
    await pub.get('/help/hound?q=refund');
    const botUa = { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' };
    await pub.req('GET', '/help/hound?q=warranty', undefined, botUa);
    const before = (await c.get(`/v1/help-center/report?storeId=${storeId}`)).body;
    await pub.req('GET', '/help/hound/a/returns-and-exchanges', undefined, botUa);
    const report = (await c.get(`/v1/help-center/report?storeId=${storeId}`)).body;
    assert.deepEqual(report.misses.map((m: any) => [m.term, m.searches]), [['gift cards', 2]]);
    assert.equal(report.totals.views, before.totals.views, 'bot views are not counted');
  });

  it('serves a sitemap, canonical links and article JSON-LD', async () => {
    const pub = new Client(base);
    const map = await pub.get('/help/hound/sitemap.xml');
    assert.equal(map.status, 200);
    assert.match(map.headers['content-type'], /xml/);
    assert.match(map.body, /<loc>http:\/\/[^<]+\/help\/hound\/a\/returns-and-exchanges<\/loc><lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>/);
    assert.doesNotMatch(map.body, /escalation/);
    const page = (await pub.get('/help/hound/a/returns-and-exchanges')).body;
    assert.match(page, /<link rel="canonical" href="http:\/\/[^"]+\/help\/hound\/a\/returns-and-exchanges">/);
    const ld = JSON.parse(/<script type="application\/ld\+json">([^<]+)<\/script>/.exec(page)![1]!);
    assert.equal(ld['@graph'][0].headline, 'Returns and exchanges');
    assert.match((await pub.get('/help/hound?q=x')).body, /noindex/);
  });

  it('drafts an article from a question with AI, grounded in the knowledge base, without saving it', async () => {
    assert.equal((await c.post('/v1/knowledge/draft-article', { storeId, topic: 'gift cards' })).status, 422, 'needs AI');
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { enabled: true, main: { baseUrl: 'https://llm.test/v1', apiKey: 'sk-test-1', model: 'main-model' } });
    const count = (await c.get(`/v1/kb/articles?storeId=${storeId}`)).body.total;
    const d = await c.post('/v1/knowledge/draft-article', { storeId, topic: 'gift cards' });
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(d.body.title, 'About gift cards');
    assert.match(d.body.body, /## gift cards/);
    assert.equal((await c.get(`/v1/kb/articles?storeId=${storeId}`)).body.total, count, 'nothing saved');
  });

  it('articles have a language: the help center switches, the widget suggests in the visitor’s language', async () => {
    assert.equal((await c.post('/v1/kb/articles', { storeId, title: 'x', body: 'y', language: 'not a lang' })).status, 422);
    const de = (await c.post('/v1/kb/articles', { storeId, title: 'Rücksendungen', body: 'Rücksendung innerhalb von 30 Tagen.', isPublic: true, category: 'Bestellungen', language: 'DE' })).body;
    assert.equal(de.language, 'de');
    await drain(app);
    const pub = new Client(base);
    const home = (await pub.get('/help/hound')).body;
    assert.match(home, /<nav class="langs">.*hreflang="de">Deutsch<\/a>/);
    assert.doesNotMatch(home, /Rücksendungen/, 'default language page leaves German out');
    const german = (await pub.get('/help/hound?lang=de')).body;
    assert.match(german, /<html lang="de">/);
    assert.match(german, /Rücksendungen/);
    assert.match(german, /Returns and exchanges/, 'articles for any language stay');
    assert.match(german, /name="lang" value="de"/);
    const page = (await pub.get(`/help/hound/a/${de.slug}`)).body;
    assert.match(page, /<html lang="de">/);
    assert.match(page, /"inLanguage":"de"/);
    await c.patch(`/v1/channels/${widget.id}`, { settings: { articleSuggestions: true } });
    const w = (lang: string) => pub.req('GET', `/v1/widget/${widget.publicKey}/articles?lang=${lang}`).then((r) => r.body.articles.map((a: any) => a.title));
    assert.ok((await w('de-AT')).includes('Rücksendungen'));
    assert.ok(!(await w('en-US')).includes('Rücksendungen'));
    await c.patch(`/v1/kb/articles/${de.id}`, { language: null });
    assert.equal((await c.get(`/v1/kb/articles/${de.id}`)).body.language, null);
  });

  it('the widget config lists visitor-editable customer attributes as contact fields', async () => {
    await c.post('/v1/attributes', { appliesTo: 'customer', key: 'shoe_size', label: 'Shoe size', type: 'number', visitorEditable: true });
    await c.post('/v1/attributes', { appliesTo: 'customer', key: 'vip', label: 'VIP', type: 'checkbox' });
    const cfg = (await new Client(base).get(`/v1/widget/${widget.publicKey}/config`)).body;
    assert.deepEqual(cfg.contactFields, [{ key: 'shoe_size', label: 'Shoe size', type: 'number', options: [], description: null }]);
  });
});
