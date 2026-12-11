import { expect, test } from '@playwright/test';
import { adminApi, BASE, json, seedStore } from './helpers';

test('widget: visitor chats, the agent reply arrives live, the visitor rates the resolved chat', async ({ page }) => {
  const api = await adminApi();
  const { store, widget } = await seedStore(api, `E2E widget ${Date.now()}`);
  const s = await json(api.get(`/v1/stores/${store.id}`));
  await json(api.patch(`/v1/stores/${store.id}`, { data: { autoReply: { ...s.autoReply, csat: { enabled: true, delayMinutes: 0, text: 'Rate us' } } } }));

  // A store page on another origin embedding the snippet (a loopback origin: Chrome blocks public
  // pages from loading scripts off localhost, which a real deployment never does).
  await page.route('http://127.0.0.1:3399/', (route) =>
    route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><h1>Shop</h1><script src="${BASE}/widget/widget.js" data-channel="${widget.publicKey}" async></script></body></html>` }),
  );
  await page.goto('http://127.0.0.1:3399/');
  const launcher = page.locator('#chathound-widget .l');
  await expect(launcher).toBeVisible();
  await launcher.click();
  const input = page.locator('#chathound-widget textarea').last();
  await input.fill('Do you ship to Iceland?');
  await input.press('Enter');
  await expect(page.locator('#chathound-widget .m.v').last()).toContainText('Do you ship to Iceland?');

  // The agent answers and resolves; the reply and the rating prompt appear without a reload.
  let conv: any;
  await expect
    .poll(async () => {
      conv = (await json(api.get(`/v1/conversations?storeId=${store.id}`))).data[0];
      return conv?.id;
    })
    .toBeTruthy();
  await json(api.post(`/v1/conversations/${conv.id}/reply`, { data: { text: 'Yes, in 4 to 6 days.', status: 'resolved' } }));
  await expect(page.locator('#chathound-widget')).toContainText('Yes, in 4 to 6 days.');
  const rate = page.locator('#chathound-widget .rate');
  await expect(rate).toBeVisible({ timeout: 15_000 });
  await rate.getByRole('button', { name: '5/5' }).click();
  await expect.poll(async () => (await json(api.get(`/v1/conversations/${conv.id}/csat`)))[0]?.rating).toBe(5);
});
