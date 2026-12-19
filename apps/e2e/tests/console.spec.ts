import { expect, test } from '@playwright/test';
import { adminApi, inboundEmail, seedStore, signIn, useStore } from './helpers';

test('command palette finds a conversation and opens it', async ({ page }) => {
  const api = await adminApi();
  const { store, email } = await seedStore(api, `E2E palette ${Date.now()}`);
  const subject = `Quokka plush ${Date.now()}`;
  const { conversationId } = await inboundEmail(api, email, 'Quinn <quinn@example.com>', subject, 'Is the quokka plush back in stock?');

  await signIn(page);
  await useStore(page, store.id);
  await page.goto('/inbox');
  // Wait for the console (and its global shortcut) before pressing it.
  await expect(page.getByRole('button', { name: /^Search/ })).toBeVisible();
  await expect(page.locator('.folders')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.locator('.cmdk');
  await expect(palette).toBeVisible();
  await palette.locator('input').fill('Quokka plush');
  await expect(palette.locator('.it').first()).toContainText('Quinn');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/inbox/${conversationId}`));
  await expect(page.locator('.timeline')).toContainText('quokka plush back in stock');
});

test('bell shows a mention and opening it clears it; filters save as a view', async ({ page }) => {
  const api = await adminApi();
  const { store, email } = await seedStore(api, `E2E bell ${Date.now()}`);
  const { conversationId } = await inboundEmail(api, email, 'pia@example.com', 'Bell test', 'hello there');
  const me = await (await api.get('/v1/auth/me')).json();
  await api.post('/v1/notifications/read-all', { data: {} });
  await api.post(`/v1/conversations/${conversationId}/notes`, { data: { text: '@admin please look', mentions: [me.id] } });

  await signIn(page);
  await useStore(page, store.id);
  await page.goto('/customers');
  const bell = page.getByRole('button', { name: 'Notifications' });
  await expect(bell.locator('.badge')).toHaveText('1');
  await bell.click();
  await page.locator('.el-popover .item').filter({ hasText: 'Bell test' }).first().click();
  await expect(page).toHaveURL(new RegExp(`/inbox/${conversationId}`));
  await expect(bell.locator('.badge')).toHaveCount(0);

  await page.getByRole('button', { name: 'Filter' }).click();
  await page.locator('.filter-pop .el-checkbox').filter({ hasText: 'SLA overdue' }).click();
  await page.getByRole('button', { name: 'Save as view' }).click();
  await page.locator('.el-message-box input').fill('Late ones');
  await page.locator('.el-message-box').getByRole('button', { name: 'OK' }).click();
  await expect(page.locator('.folders .view', { hasText: 'Late ones' }).first()).toBeVisible();
});
