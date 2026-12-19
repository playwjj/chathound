import { expect, test } from '@playwright/test';
import { adminApi, inboundEmail, seedStore, signIn, useStore } from './helpers';

test('live dashboard: shows the waiting conversation and the signed-in agent', async ({ page }) => {
  const api = await adminApi();
  const { store, email } = await seedStore(api, `E2E live ${Date.now()}`);
  await inboundEmail(api, email, 'Lea <lea@example.com>', 'Waiting', 'Is anyone there?');

  await signIn(page);
  await useStore(page, store.id);
  await page.goto('/reports');
  await page.getByRole('radio', { name: 'Live' }).click({ force: true });
  const live = page.locator('.live');
  await expect(live.locator('.tile', { hasText: 'Unassigned' }).locator('b')).toHaveText('1');
  await expect(live.locator('.tile', { hasText: 'Waiting for a reply' }).locator('b')).toHaveText('1');
  await expect(live.locator('.tile', { hasText: 'New conversations' }).locator('b')).toHaveText('1');
  await expect(live.locator('.agents')).toContainText('Online');
  await live.locator('.tile', { hasText: 'Unassigned' }).click();
  await expect(page).toHaveURL(/\/inbox/);
});
