import { request, type APIRequestContext, type Page } from '@playwright/test';

export const ADMIN = { username: process.env.E2E_ADMIN_USER ?? 'admin', password: process.env.E2E_ADMIN_PASSWORD ?? 'Kestrel7413' };
export const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3300';

/** An API client signed in as the admin, for seeding data the UI then works on. */
export async function adminApi(): Promise<APIRequestContext> {
  const api = await request.newContext({ baseURL: BASE });
  const r = await api.post('/v1/auth/login', { data: ADMIN });
  if (!r.ok()) throw new Error(`Admin sign-in failed: ${r.status()} ${await r.text()}`);
  if ((await r.json()).mustChangePassword) {
    await api.put('/v1/auth/password', { data: { currentPassword: ADMIN.password, newPassword: ADMIN.password } });
  }
  // The first-run setup wizard auto-opens until completed; e2e seeds its own data.
  await api.post('/v1/onboarding/wizard-complete', { data: { skipped: ['commerce', 'email', 'ai', 'knowledge'] } });
  return api;
}

export async function json<T = any>(p: Promise<{ ok(): boolean; json(): Promise<any>; status(): number; text(): Promise<string> }>): Promise<T> {
  const r = await p;
  if (!r.ok()) throw new Error(`HTTP ${r.status()}: ${await r.text()}`);
  return r.json();
}

/** A store with an email channel and a widget channel; names are unique per run. */
export async function seedStore(api: APIRequestContext, name: string) {
  const store = await json(api.post('/v1/stores', { data: { name } }));
  const email = await json(api.post(`/v1/stores/${store.id}/channels`, { data: { kind: 'email', name: 'Support', settings: { address: `help-${store.id.toLowerCase()}@e2e.test` } } }));
  const widget = await json(api.post(`/v1/stores/${store.id}/channels`, { data: { kind: 'widget', name: 'Chat' } }));
  return { store, email, widget };
}

export async function inboundEmail(api: APIRequestContext, channel: any, from: string, subject: string, text: string) {
  const raw = [`From: ${from}`, `To: ${channel.settings.address}`, `Subject: ${subject}`, `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@e2e>`, 'Content-Type: text/plain; charset=utf-8', '', text].join('\r\n');
  return json(api.post(`/v1/inbound/email/${channel.publicKey}`, { headers: { 'content-type': 'message/rfc822', authorization: `Bearer ${channel.inboundSecret}` }, data: Buffer.from(raw) }));
}

export async function signIn(page: Page) {
  await page.goto('/login');
  await page.getByPlaceholder('Username').fill(ADMIN.username);
  await page.getByPlaceholder('Password').fill(ADMIN.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL(/\/(inbox|password)/);
}

/** Pick the store in the rail switcher when there is more than one. */
export async function useStore(page: Page, storeId: string) {
  await page.evaluate((id) => localStorage.setItem('chd.store', id), storeId);
}
