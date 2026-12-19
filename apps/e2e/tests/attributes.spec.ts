import { expect, test } from '@playwright/test';
import { adminApi, inboundEmail, json, seedStore, signIn, useStore } from './helpers';

test('custom attributes: agents fill them in the conversation sidebar', async ({ page }) => {
  const api = await adminApi();
  const stamp = Date.now();
  const { store, email } = await seedStore(api, `E2E attrs ${stamp}`);
  const key = `warranty_${stamp}`;
  await json(api.post('/v1/attributes', { data: { appliesTo: 'conversation', key, label: `Warranty ${stamp}`, type: 'text' } }));
  const level = `level_${stamp}`;
  await json(api.post('/v1/attributes', { data: { appliesTo: 'customer', key: level, label: `Level ${stamp}`, type: 'list', options: ['gold', 'silver'] } }));
  const { conversationId } = await inboundEmail(api, email, 'Ivo Test <ivo@example.com>', 'Kettle broke', 'It stopped heating.');

  await signIn(page);
  await useStore(page, store.id);
  await page.goto(`/inbox/${conversationId}`);
  const panel = page.locator('.panel');
  const row = panel.locator('.kv', { hasText: `Warranty ${stamp}` });
  await expect(row).toContainText('—');
  await row.locator('.val').click();
  await row.locator('input').fill('W-2231');
  await row.locator('input').press('Enter');
  await expect(row).toContainText('W-2231');
  await expect
    .poll(async () => (await json(api.get(`/v1/conversations/${conversationId}`))).customAttributes[key])
    .toBe('W-2231');

  const lv = panel.locator('.kv', { hasText: `Level ${stamp}` });
  await lv.locator('.el-select').click();
  await page.getByRole('option', { name: 'gold' }).click();
  await expect(lv).toContainText('gold');
});
