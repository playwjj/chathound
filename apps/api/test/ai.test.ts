import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { after, before, describe, it } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Client, drain, rawEmail, resetDatabase, startApp, testEnv } from './helpers.js';
import { fakeClaude, fakeModel, fakeShop, installFakes, shopifyOrder } from './fakes.js';

testEnv();

describe('M3-M5: commerce, AI guardrails, knowledge, widget', () => {
  let app: INestApplication;
  let base: string;
  let c: Client;
  let storeId: string;
  let email: any;
  let widget: any;
  let connection: any;

  const inbound = (raw: string) =>
    new Client(base).req('POST', `/v1/inbound/email/${email.publicKey}`, raw, { 'content-type': 'message/rfc822', authorization: `Bearer ${email.inboundSecret}` });
  let seq = 0;
  const mail = async (from: string, subject: string, text: string) => {
    const r = await inbound(rawEmail({ from, to: 'help@shop.test', subject, text, messageId: `<t${++seq}@x.test>` }));
    assert.equal(r.status, 202, JSON.stringify(r.body));
    await drain(app);
    return r.body.conversationId as string;
  };
  const messages = async (id: string) => (await c.get(`/v1/conversations/${id}/messages`)).body as any[];

  before(async () => {
    await resetDatabase();
    const { external } = await import('../src/common/http.js');
    external.fetch = installFakes();
    ({ app, base } = await startApp());
    c = new Client(base);
    await c.login('admin', 'Kestrel7413');
    storeId = (await c.post('/v1/stores', { name: 'Hound Shoes' })).body.id;
    email = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'email', name: 'Mail', settings: { address: 'help@shop.test' } })).body;
    widget = (await c.post(`/v1/stores/${storeId}/channels`, { kind: 'widget', name: 'Site chat', settings: { allowedOrigins: ['https://shop.test'] } })).body;
    fakeShop.orders = [shopifyOrder(1001, 'ann@example.com', { shipped: true }), shopifyOrder(1002, 'ben@example.com')];
  });
  after(async () => {
    await app?.close();
  });

  it('connects Shopify, syncs orders and products, rejects bad webhooks', async () => {
    const bad = await c.post(`/v1/stores/${storeId}/commerce-connections`, { platform: 'shopify', baseUrl: 'not a shop', credentials: { accessToken: 'x' } });
    assert.equal(bad.status, 422);
    const r = await c.post(`/v1/stores/${storeId}/commerce-connections`, {
      platform: 'shopify',
      baseUrl: 'hound.myshopify.com',
      credentials: { accessToken: 'shpat_secret_token_1234', webhookSecret: 'whsec' },
    });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.name, 'Fake Shop');
    assert.equal(r.body.credentials.accessToken, '••••1234');
    connection = r.body;
    await drain(app);
    const kb = await c.get(`/v1/kb/articles?storeId=${storeId}&source=product`);
    assert.equal(kb.body.total, 1);

    const payload = JSON.stringify({ id: 9003, name: '#1003', email: 'ann@example.com', financial_status: 'paid', fulfillment_status: null, line_items: [], total_price: '10.00', currency: 'USD' });
    const hook = (sig: string) => new Client(base).req('POST', new URL(connection.webhookUrl).pathname, payload, { 'content-type': 'application/json', 'x-shopify-topic': 'orders/create', 'x-shopify-hmac-sha256': sig });
    assert.equal((await hook('bad')).status, 401);
    const ok = await hook(createHmac('sha256', 'whsec').update(payload).digest('base64'));
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
  });

  it('a new email customer sees their orders in the sidebar', async () => {
    const id = await mail('Ann <ann@example.com>', 'hello', 'Just saying hi');
    const conv = await c.get(`/v1/conversations/${id}`);
    const cust = await c.get(`/v1/customers/${conv.body.customer.id}`);
    const numbers = cust.body.orders.map((o: any) => o.number).sort();
    assert.deepEqual(numbers, ['#1001', '#1003']);
    const o = cust.body.orders.find((x: any) => x.number === '#1001');
    assert.equal(o.tracking[0].number, 'JD0123456789');
    assert.match(o.adminUrl, /hound\.myshopify\.com\/admin\/orders\/10001/);
  });

  it('AI settings: keys masked, guardrail limits enforced, connection test', async () => {
    const r = await c.patch(`/v1/stores/${storeId}/ai-settings`, {
      enabled: true,
      main: { baseUrl: 'https://llm.test/v1', apiKey: 'sk-live-abcdef9999', model: 'main-model', inputPrice: 1, outputPrice: 2 },
      embedding: { baseUrl: 'https://llm.test/v1', apiKey: 'sk-live-abcdef9999', model: 'embed-model' },
      autoReply: false,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.main.apiKey, '••••9999');
    assert.ok(r.body.tierAIntents.includes('order_status'));
    // Tier A can only be narrowed, never widened; confidence only stricter.
    assert.equal((await c.patch(`/v1/stores/${storeId}/ai-settings`, { disabledIntents: ['refund_request'] })).status, 422);
    assert.equal((await c.patch(`/v1/stores/${storeId}/ai-settings`, { minConfidence: 0.3 })).status, 422);
    const t = await c.post(`/v1/stores/${storeId}/ai-settings/test`, { which: 'main' });
    assert.equal(t.body.ok, true);
    // Echoing the masked key back must not overwrite the real one.
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { main: { baseUrl: 'https://llm.test/v1', apiKey: 'sk-real-7777', model: 'main-model' } });
    const echo = await c.patch(`/v1/stores/${storeId}/ai-settings`, { main: { baseUrl: 'https://llm.test/v1', apiKey: '••••0000', model: 'main-model' } });
    assert.equal(echo.body.main.apiKey, '••••7777');
  });

  it('with auto-replies off, an order question gets a cited draft, not a reply', async () => {
    const id = await mail('ann@example.com', 'Where is my order?', 'Where is my order #1001?');
    const msgs = await messages(id);
    const draft = msgs.find((m) => m.kind === 'ai_draft');
    assert.ok(draft, JSON.stringify(msgs));
    assert.match(draft.text, /JD0123456789/);
    assert.equal(msgs.filter((m) => m.direction === 'out').length, 0);
    const conv = await c.get(`/v1/conversations/${id}`);
    assert.equal(conv.body.intent, 'order_status');
    assert.equal(conv.body.aiTier, 'A');
    const run = await c.get(`/v1/ai-runs/${draft.aiRunId}`);
    assert.deepEqual(run.body.citations, ['order:#1001']);
    assert.equal(run.body.toolCalls[0].name, 'get_order');
    // Agent sends it edited: disposition recorded.
    const sent = await c.post(`/v1/conversations/${id}/drafts/${draft.id}/send`, { text: draft.text + ' Thanks!' });
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    assert.equal(sent.body.senderType, 'ai_assisted');
    assert.equal((await c.get(`/v1/ai-runs/${draft.aiRunId}`)).body.disposition, 'edited');
  });

  it('tier A auto-reply goes out only when verified; unverifiable hands over', async () => {
    await c.patch(`/v1/stores/${storeId}/ai-settings`, { autoReply: true });
    const id = await mail('ben@example.com', 'order', 'Where is my order #1002?');
    let msgs = await messages(id);
    const auto = msgs.find((m) => m.senderType === 'ai_auto');
    assert.ok(auto, JSON.stringify(msgs));
    assert.match(auto.text, /unfulfilled/);
    // Asking for someone else's order: the tool refuses, AI hands over instead of guessing.
    const id2 = await mail('ben@example.com', 'other', 'Where is order #1001?');
    msgs = await messages(id2);
    assert.equal(msgs.filter((m) => m.senderType === 'ai_auto').length, 0);
    const conv = await c.get(`/v1/conversations/${id2}`);
    assert.equal(conv.body.needsHuman, true);
    assert.ok(msgs.some((m) => m.kind === 'event' && /handed over/.test(m.text)));
    const runs = await c.get(`/v1/ai-runs?conversationId=${id2}&purpose=reply`);
    assert.equal(runs.body.data[0].disposition, 'handoff');
    assert.equal(runs.body.data[0].toolCalls[0].error, 'not_found');
  });

  it('tier C (refund) is draft only and cannot be sent by an API token', async () => {
    const id = await mail('ann@example.com', 'refund', 'I want a refund for #1001');
    const msgs = await messages(id);
    assert.equal(msgs.filter((m) => m.direction === 'out').length, 0);
    const draft = msgs.find((m) => m.kind === 'ai_draft');
    assert.ok(draft);
    const conv = await c.get(`/v1/conversations/${id}`);
    assert.equal(conv.body.aiTier, 'C');
    assert.equal(conv.body.needsHuman, true);
    const tok = await c.post('/v1/tokens', { name: 'bot', permissions: ['inbox.read', 'inbox.reply'] });
    const bot = new Client(base, tok.body.token);
    const r = await bot.post(`/v1/conversations/${id}/drafts/${draft.id}/send`, {});
    assert.equal(r.status, 403);
    assert.equal(r.body.error.code, 'human_required');
  });

  it('knowledge base: policy answer cites the article (embedding retrieval)', async () => {
    const a = await c.post('/v1/kb/articles', { storeId, title: 'Return policy', body: 'You can return unworn items within 30 days for a full refund. Return shipping is free.' });
    assert.equal(a.status, 201);
    await drain(app);
    const s = await c.get(`/v1/kb/search?storeId=${storeId}&q=${encodeURIComponent('return policy days')}`);
    assert.equal(s.body.mode, 'embedding');
    assert.equal(s.body.hits[0].articleId, a.body.id);
    const id = await mail('carl@example.com', 'returns', 'What is your return policy?');
    const msgs = await messages(id);
    const auto = msgs.find((m) => m.senderType === 'ai_auto');
    assert.ok(auto, JSON.stringify(msgs.map((m) => [m.kind, m.senderType, m.text])));
    assert.match(auto.text, /30 days/);
  });

  it('keyword retrieval works for Chinese without embeddings', async () => {
    const { tokens } = await import('../src/knowledge/knowledge.service.js');
    assert.ok(tokens('退货政策').includes('退货'));
  });

  it('automation rule tags and assigns by intent', async () => {
    const me = await c.get('/v1/auth/me');
    const r = await c.post('/v1/automation-rules', { storeId, name: 'Refunds to me', conditions: { intents: ['refund_request'] }, actions: { addTags: ['refund'], assignTo: me.body.id, priority: 'high' } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const id = await mail('dana@example.com', 'money back', 'Please refund me');
    const conv = await c.get(`/v1/conversations/${id}`);
    assert.deepEqual(conv.body.tags, ['refund']);
    assert.equal(conv.body.assignee.id, me.body.id);
    assert.equal(conv.body.priority, 'high');
  });

  it('usage report sums tokens and cost', async () => {
    const u = await c.get(`/v1/reports/ai-usage?storeId=${storeId}`);
    assert.equal(u.status, 200);
    assert.ok(u.body.totals.prompt > 0);
    assert.ok(u.body.totals.cost > 0);
    assert.ok(u.body.replies.dispositions.auto_sent >= 2);
  });

  it('widget: origin check, anonymous visitor never gets order data', async () => {
    const w = new Client(base);
    const key = widget.publicKey;
    assert.equal((await w.req('GET', `/v1/widget/${key}/config`, undefined, { origin: 'https://evil.test' })).status, 403);
    const cfg = await w.req('GET', `/v1/widget/${key}/config`, undefined, { origin: 'https://shop.test' });
    assert.equal(cfg.status, 200);
    assert.equal(cfg.body.storeName, 'Hound Shoes');
    const s = await w.req('POST', `/v1/widget/${key}/session`, {}, { origin: 'https://shop.test' });
    const token = s.body.visitorToken;
    const h = { origin: 'https://shop.test', 'x-visitor-token': token };
    const sent = await w.req('POST', `/v1/widget/${key}/messages`, { text: 'Where is my order #1001?', email: 'ann@example.com' }, h);
    assert.equal(sent.status, 201, JSON.stringify(sent.body));
    await drain(app);
    const got = await w.req('GET', `/v1/widget/${key}/messages`, undefined, h);
    // Claimed email is not verified: no order tools, handover notice instead of order details.
    const texts = got.body.messages.map((m: any) => m.text).join('\n');
    assert.doesNotMatch(texts, /JD0123456789/);
    assert.match(texts, /teammate/);
    const conv = await c.get(`/v1/conversations/${sent.body.conversationId}`);
    assert.equal(conv.body.customer.email, null);
    // Agent reply shows up for the visitor.
    await c.post(`/v1/conversations/${sent.body.conversationId}/reply`, { text: 'Hi, can you confirm from your order email?' });
    const got2 = await w.req('GET', `/v1/widget/${key}/messages`, undefined, h);
    assert.equal(got2.body.messages.at(-1).from, 'agent');
    assert.equal((await w.req('GET', `/v1/widget/${key}/messages`, undefined, { origin: 'https://shop.test', 'x-visitor-token': 'wv_forged' })).status, 401);
  });

  it('provider failure leaves the conversation for a human', async () => {
    fakeModel.fail = true;
    const id = await mail('erin@example.com', 'q', 'Do you ship to Canada?');
    fakeModel.fail = false;
    const conv = await c.get(`/v1/conversations/${id}`);
    assert.equal(conv.body.intent, null);
    const msgs = await messages(id);
    assert.equal(msgs.filter((m) => m.direction === 'out').length, 0);
    const runs = await c.get(`/v1/ai-runs?conversationId=${id}`);
    assert.equal(runs.body.data[0].disposition, 'error');
  });

  it('native Claude API: tool calls, thinking replayed, prompt caching, fallbacks; no Claude embeddings', async () => {
    const bad = await c.patch(`/v1/stores/${storeId}/ai-settings`, { embedding: { kind: 'anthropic', baseUrl: 'https://claude.test', apiKey: 'k', model: 'claude-opus-5-5' } });
    assert.equal(bad.status, 422);
    const r = await c.patch(`/v1/stores/${storeId}/ai-settings`, {
      main: { kind: 'anthropic', baseUrl: 'https://claude.test', apiKey: 'sk-ant-test-4242', model: 'claude-opus-5-5', inputPrice: 4, outputPrice: 20 },
      fast: { kind: 'anthropic', baseUrl: 'https://claude.test', apiKey: 'sk-ant-test-4242', model: 'claude-haiku-5-5' },
      autoReply: false,
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.main.kind, 'anthropic');
    const t = (await c.post(`/v1/stores/${storeId}/ai-settings/test`, { which: 'main' })).body;
    assert.equal(t.ok, true, JSON.stringify(t));
    fakeClaude.requests.length = 0;
    const openaiCalls = fakeModel.requests.filter((q) => q.path.endsWith('/chat/completions')).length;

    const id = await mail('ann@example.com', 'Order again', 'Where is my order #1001?');
    const draft = (await messages(id)).find((m) => m.kind === 'ai_draft');
    assert.ok(draft, 'a draft from Claude');
    assert.match(draft.text, /JD0123456789/);
    assert.equal(fakeModel.requests.filter((q) => q.path.endsWith('/chat/completions')).length, openaiCalls, 'nothing went to the OpenAI-compatible endpoint');

    const reqs = fakeClaude.requests;
    for (const q of reqs) {
      assert.ok([q.headers.get('x-api-key'), q.headers.get('authorization')].some((v) => v?.endsWith('sk-ant-test-4242')));
      assert.ok(q.headers.get('anthropic-version'));
      assert.ok(!('temperature' in q.body), 'no sampling parameters');
      assert.ok(!q.body.messages.some((m: any) => m.role === 'system'), 'system prompt is top-level');
      assert.deepEqual(q.body.cache_control, { type: 'ephemeral' });
    }
    const classify = reqs.find((q) => q.body.model === 'claude-haiku-5-5');
    assert.ok(classify, 'the fast model classifies');
    assert.ok(!('fallbacks' in classify.body));
    const replies = reqs.filter((q) => q.body.model === 'claude-opus-5-5');
    assert.equal(replies.length, 2, 'tool call, then the answer');
    assert.equal(replies[0].body.fallbacks, 'default');
    assert.match(replies[0].headers.get('anthropic-beta') ?? '', /server-side-fallback-2026-07-01/);
    assert.ok(replies[0].body.tools.some((t: any) => t.name === 'get_order' && t.input_schema));
    const second = replies[1].body.messages;
    const assistant = second.find((m: any) => m.role === 'assistant');
    assert.equal(assistant.content[0].type, 'thinking');
    assert.equal(assistant.content[0].signature, 'sig-2', 'thinking block replayed unchanged');
    const results = second.at(-1);
    assert.equal(results.role, 'user');
    assert.equal(results.content[0].type, 'tool_result');
    assert.equal(results.content[0].tool_use_id, assistant.content.find((b: any) => b.type === 'tool_use').id);

    const run = (await c.get(`/v1/ai-runs/${draft.aiRunId}`)).body;
    assert.equal(run.model, 'claude-opus-5-5');
    assert.ok(run.cost > 0, "cost estimated from the configured prices");
  });

  it('widget return request: tagged message, order check for agents only, can be turned off', async () => {
    const w = new Client(base);
    const key = widget.publicKey;
    const cfg = await w.req('GET', `/v1/widget/${key}/config`, undefined, { origin: 'https://shop.test' });
    assert.equal(cfg.body.returnRequests, true);
    const start = async () => {
      const s = await w.req('POST', `/v1/widget/${key}/session`, {}, { origin: 'https://shop.test' });
      return { origin: 'https://shop.test', 'x-visitor-token': s.body.visitorToken };
    };
    const ask = (h: Record<string, string>, body: Record<string, unknown>) =>
      w.req('POST', `/v1/widget/${key}/return-request`, { orderNumber: '#1001', email: 'ann@example.com', items: 'Trail runner, size 42', reason: 'wrong_size', resolution: 'exchange', ...body }, h);
    const noteOf = async (convId: string) => (await messages(convId)).find((m) => m.kind === 'note' && /Return request check/.test(m.text))?.text ?? '';

    const h1 = await start();
    assert.equal((await ask(h1, { reason: 'bored' })).status, 422);
    const r = await ask(h1, { orderNumber: '1001', email: 'Ann@Example.com', note: 'Too small' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    await drain(app);
    const conv = (await c.get(`/v1/conversations/${r.body.conversationId}`)).body;
    assert.ok(conv.tags.includes('return-request'));
    const first = (await messages(conv.id)).find((m) => m.direction === 'in');
    assert.match(first.text, /Return request \(exchange\)\nOrder: #1001\nItems: Trail runner, size 42\nReason: Wrong size or fit\nNote: Too small/);
    assert.match(await noteOf(conv.id), /✓ Order #1001 matches/);
    // The visitor sees their own request, never the order check.
    const seen = (await w.req('GET', `/v1/widget/${key}/messages`, undefined, h1)).body;
    const texts = JSON.stringify(seen);
    assert.match(texts, /Return request/);
    assert.doesNotMatch(texts, /Return request check|matches|JD0123456789/);

    const h2 = await start();
    const wrong = await ask(h2, { email: 'mallory@example.com' });
    assert.equal(wrong.status, 201);
    assert.match(await noteOf(wrong.body.conversationId), /exists but the email given \(mallory@example.com\) does not match/);
    const h3 = await start();
    const missing = await ask(h3, { orderNumber: '#999999' });
    assert.match(await noteOf(missing.body.conversationId), /not among the synced orders/);

    await c.patch(`/v1/channels/${widget.id}`, { settings: { returnRequests: false } });
    assert.equal((await w.req('GET', `/v1/widget/${key}/config`, undefined, { origin: 'https://shop.test' })).body.returnRequests, false);
    assert.equal((await ask(await start(), {})).status, 404);
  });

  it('Prometheus metrics: token with metrics.read only, queue, AI calls by provider, SSE', async () => {
    const scrape = (token?: string) => fetch(`${base}/metrics`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
    assert.equal((await scrape()).status, 401);
    const other = (await c.post('/v1/tokens', { name: 'reader', permissions: ['inbox.read'] })).body.token;
    assert.equal((await scrape(other)).status, 403);
    const tok = await c.post('/v1/tokens', { name: 'prometheus', permissions: ['metrics.read'] });
    assert.equal(tok.status, 201, JSON.stringify(tok.body));
    const ctrl = new AbortController();
    const sse = await fetch(`${base}/v1/events/stream`, { headers: { cookie: (c as any).cookie }, signal: ctrl.signal });
    assert.equal(sse.status, 200);
    const res = await scrape(tok.body.token);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/plain; version=0\.0\.4/);
    const text = await res.text();
    ctrl.abort();
    for (const re of [
      /^chathound_info\{version="[^"]+"\} 1$/m,
      /^chathound_jobs\{status="queued"\} \d+$/m,
      /^chathound_jobs_oldest_due_seconds \d+$/m,
      /^chathound_conversations\{status="open"\} [1-9]\d*$/m,
      /^chathound_ai_requests_total\{kind="openai",outcome="ok",purpose="chat"\} [1-9]\d*$/m,
      /^chathound_ai_requests_total\{kind="openai",outcome="error",purpose="chat"\} [1-9]\d*$/m,
      /^chathound_ai_requests_total\{kind="anthropic",outcome="ok",purpose="chat"\} [1-9]\d*$/m,
      /^chathound_ai_request_duration_seconds_bucket\{kind="anthropic",le="\+Inf",purpose="chat"\} [1-9]\d*$/m,
      /^chathound_jobs_processed_total\{outcome="succeeded",type="[a-z_.]+"\} [1-9]\d*$/m,
      /^chathound_sse_connections\{kind="agent"\} 1$/m,
      /^# TYPE chathound_ai_request_duration_seconds histogram$/m,
    ]) assert.match(text, re);
    assert.equal((await fetch(`${base}/v1/metrics`, { headers: { authorization: `Bearer ${tok.body.token}` } })).status, 404);
  });
});
