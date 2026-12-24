import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { adminApi, inboundEmail, seedStore, signIn, useStore } from './helpers';

test('quotehound: connect it in the settings, see the quotations next to the conversation', async ({ page }) => {
  const token = 'e2e-token-e2e-token-e2e-token-e2e';
  const told: any[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end('{}');
      if (req.method === 'POST') {
        told.push(JSON.parse(body));
        return res.writeHead(204).end();
      }
      if (!req.url!.includes('/quotes')) return res.end(JSON.stringify({ app: 'quotehound', siteName: 'Trade Shop' }));
      const base = { kind: 'bulk', stage: null, currency: 'USD', quotedAt: null, validUntil: null, total: null };
      res.end(JSON.stringify({ quotes: [
        { ...base, number: 'Q-2026-0009', status: 'quoted', total: '12500.0000', validUntil: '2099-01-31', createdAt: '2026-12-20T08:00:00.000Z', adminUrl: 'https://trade.test/admin/quotes/9' },
        { ...base, number: 'Q-2026-0008', kind: 'sample', status: 'pending', createdAt: '2026-12-10T08:00:00.000Z', adminUrl: 'https://trade.test/admin/quotes/8' },
      ] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const api = await adminApi();
    const { store, email } = await seedStore(api, `E2E quotehound ${Date.now()}`);
    await signIn(page);
    await useStore(page, store.id);
    await page.goto('/settings/commerce');
    await page.getByRole('button', { name: 'Connect a store' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('QuoteHound', { exact: true }).click();
    await dialog.getByPlaceholder('https://www.yourcompany.com').fill(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    await dialog.locator('input[type=password]').fill(token);
    await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(page.getByText('Trade Shop')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Register webhooks' })).toHaveCount(0);

    const { conversationId } = await inboundEmail(api, email, 'Ann Buyer <ann@acme.test>', 'Price', 'Can you do better on the price?');
    await page.goto(`/inbox/${conversationId}`);
    const list = page.locator('.quotations');
    await expect(list).toContainText('Q-2026-0009');
    await expect(list).toContainText('$12,500.00');
    await expect(list).toContainText('valid until 2099-01-31');
    await expect(list).toContainText('Not quoted yet');
    await expect(list.getByRole('link', { name: 'Open in QuoteHound' }).first()).toHaveAttribute('href', 'https://trade.test/admin/quotes/9');
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/chathound-sidebar.png` });
    await expect.poll(() => told.map((t) => [t.id, t.email])).toEqual([[conversationId, 'ann@acme.test']]);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
