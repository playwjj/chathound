/**
 * In-process fakes for external services: a Shopify Admin GraphQL endpoint
 * and an OpenAI-compatible model whose behaviour is scripted from the
 * conversation (so guardrail paths can be tested deterministically).
 */
export interface FakeOrder {
  id: string;
  legacyResourceId: string;
  name: string;
  email: string;
  createdAt: string;
  updatedAt: string;
  cancelledAt: null;
  currencyCode: string;
  displayFinancialStatus: string;
  displayFulfillmentStatus: string;
  totalPriceSet: { shopMoney: { amount: string } };
  customer: { id: string; email: string; displayName: string } | null;
  shippingAddress: Record<string, string> | null;
  lineItems: { nodes: Array<{ title: string; sku: string; quantity: number; originalUnitPriceSet: { shopMoney: { amount: string } } }> };
  fulfillments: Array<{ status: string; displayStatus: string; trackingInfo: Array<{ company: string; number: string; url: string }> }>;
}

export function shopifyOrder(n: number, email: string, opts: { shipped?: boolean } = {}): FakeOrder {
  return {
    id: `gid://shopify/Order/${9000 + n}`,
    legacyResourceId: String(9000 + n),
    name: `#${n}`,
    email,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-02T10:00:00Z',
    cancelledAt: null,
    currencyCode: 'USD',
    displayFinancialStatus: 'PAID',
    displayFulfillmentStatus: opts.shipped ? 'FULFILLED' : 'UNFULFILLED',
    totalPriceSet: { shopMoney: { amount: '59.00' } },
    customer: { id: `gid://shopify/Customer/${email.length}`, email, displayName: 'Shop Customer' },
    shippingAddress: { name: 'Shop Customer', address1: '1 Main St', city: 'Berlin', country: 'Germany', zip: '10115' },
    lineItems: { nodes: [{ title: 'Trail Runner Shoe', sku: 'TR-42', quantity: 1, originalUnitPriceSet: { shopMoney: { amount: '59.00' } } }] },
    fulfillments: opts.shipped ? [{ status: 'SUCCESS', displayStatus: 'IN_TRANSIT', trackingInfo: [{ company: 'DHL', number: 'JD0123456789', url: 'https://dhl.test/JD0123456789' }] }] : [],
  };
}

export const fakeShop = {
  orders: [] as FakeOrder[],
  products: [
    {
      id: 'gid://shopify/Product/1',
      title: 'Trail Runner Shoe',
      description: 'Lightweight trail running shoe with a grippy sole. Runs half a size small.',
      vendor: 'Hound',
      productType: 'Shoes',
      onlineStoreUrl: 'https://shop.test/products/trail-runner',
      handle: 'trail-runner',
      variants: { nodes: [{ title: '42', sku: 'TR-42', price: '59.00', inventoryQuantity: 3 }] },
    },
  ],
  calls: [] as string[],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function shopify(body: any) {
  const q: string = body.query;
  const v = body.variables ?? {};
  fakeShop.calls.push(q.slice(0, 40));
  if (q.includes('shop {')) return json({ data: { shop: { name: 'Fake Shop' } } });
  if (q.includes('products(')) return json({ data: { products: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: fakeShop.products } } });
  if (q.includes('webhookSubscriptionCreate')) return json({ data: { webhookSubscriptionCreate: { webhookSubscription: { id: 'w1' }, userErrors: [] } } });
  if (q.includes('orders(')) {
    const query: string = v.q ?? '';
    let list = fakeShop.orders;
    const email = /email:"([^"]+)"/.exec(query)?.[1];
    if (email) list = list.filter((o) => o.email === email);
    const name = /name:"#?([^"]+)"/.exec(query)?.[1];
    if (name) list = list.filter((o) => o.name === `#${name}`);
    return json({ data: { orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: list } } });
  }
  return json({ errors: [{ message: 'unknown query' }] });
}

/** Deterministic toy embedding: hashed bag of words. */
function vector(text: string): number[] {
  const v = new Array(64).fill(0);
  for (const w of text.toLowerCase().match(/[a-z0-9]+|[一-鿿]/g) ?? []) {
    let h = 0;
    for (const ch of w) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    v[h % 64] += 1;
  }
  return v;
}

export const fakeModel = { requests: [] as any[], fail: false };

function lastCustomer(messages: any[]): string {
  const m = [...messages].reverse().find((x) => x.role === 'user');
  return String(m?.content ?? '').replace(/<\/?customer_message>/g, '').trim();
}

function model(path: string, body: any) {
  fakeModel.requests.push({ path, body });
  if (fakeModel.fail) return json({ error: { message: 'model overloaded' } }, 400);
  const usage = { prompt_tokens: 100, completion_tokens: 20 };
  if (path.endsWith('/embeddings')) {
    return json({ data: body.input.map((t: string, index: number) => ({ index, embedding: vector(t) })), usage: { prompt_tokens: 10 } });
  }
  const sys = String(body.messages[0]?.content ?? '');
  const text = lastCustomer(body.messages).toLowerCase();
  const answer = (content: string, extra: any = {}) => json({ choices: [{ message: { role: 'assistant', content, ...extra }, finish_reason: 'stop' }], usage });
  if (sys.startsWith('You classify')) {
    const zh = /[一-鿿]/.test(text);
    let intent = 'general';
    let confidence = 0.6;
    if (/refund|退款/.test(text)) [intent, confidence] = ['refund_request', 0.92];
    else if (/where is|tracking|order|订单/.test(text)) [intent, confidence] = ['order_status', 0.95];
    else if (/return|退货/.test(text)) [intent, confidence] = ['return_policy', 0.9];
    else if (/size|尺码/.test(text)) [intent, confidence] = ['sizing', 0.85];
    const orderNumbers = text.match(/#\d+/g) ?? [];
    return answer(JSON.stringify({ intent, confidence, language: zh ? 'zh-CN' : 'en', orderNumbers }));
  }
  if (sys.startsWith('Reply with the single word')) return answer('OK');
  if (sys.startsWith('You edit')) {
    const raw = String(body.messages.at(-1)?.content ?? '').replace(/<\/?reply>/g, '').trim();
    return answer(`Edited (${/Make it shorter/.test(sys) ? 'shorter' : /formal/.test(sys) ? 'formal' : 'other'}): ${raw}`);
  }
  if (sys.startsWith('Translate') || sys.startsWith('Summarise')) return answer('[translated] ' + text.slice(0, 50));
  // Reply generation.
  const toolMsgs = body.messages.filter((m: any) => m.role === 'tool');
  if (!toolMsgs.length && body.tools?.length) {
    const call = (name: string, args: any) =>
      answer('', { tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
    const num = /#(\d+)/.exec(text)?.[0];
    const names = body.tools.map((t: any) => t.function.name);
    if (/ignore previous|other customer/.test(text) && names.includes('get_order')) return call('get_order', { order_number: '#1002' });
    if (num && names.includes('get_order')) return call('get_order', { order_number: num });
    if (/order|tracking|订单/.test(text) && names.includes('list_customer_orders')) return call('list_customer_orders', {});
    if (/return|退货|refund/.test(text)) return call('search_knowledge', { query: 'return policy' });
    if (/size|shoe/.test(text)) return call('search_products', { query: 'trail runner shoe size' });
  }
  const sources: string[] = [];
  let found = false;
  let summary = '';
  for (const t of toolMsgs) {
    const parsed = JSON.parse(t.content);
    const items = Array.isArray(parsed) ? parsed : [parsed];
    for (const it of items) {
      if (it.source_id) {
        sources.push(it.source_id);
        found = true;
        summary += it.tracking?.[0]?.number ? ` Tracking ${it.tracking[0].number} (${it.tracking[0].carrier}).` : it.fulfillment ? ` Order ${it.number} is ${it.fulfillment}.` : ` ${String(it.content ?? '').slice(0, 80)}`;
      }
    }
  }
  if (toolMsgs.length && !found) {
    return answer(JSON.stringify({ reply: 'Let me check with a colleague.', citations: [], handoff: true, handoff_reason: 'order not found' }));
  }
  return answer(JSON.stringify({ reply: `Hi!${summary || ' Happy to help.'}`, citations: sources, handoff: false, handoff_reason: null }));
}

export function installFakes() {
  return async (url: string, init: RequestInit): Promise<Response> => {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (url.includes('.myshopify.com/admin/api/')) return shopify(body);
    if (url.startsWith('https://llm.test/')) return model(new URL(url).pathname, body);
    return new Response('not found', { status: 404 });
  };
}
