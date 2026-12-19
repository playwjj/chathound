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

test('custom attributes: filter the inbox by a customer attribute and save it as a view', async ({ page }) => {
  const api = await adminApi();
  const stamp = Date.now();
  const { store, email } = await seedStore(api, `E2E attr filter ${stamp}`);
  const key = `tier_${stamp}`;
  const label = `Tier ${stamp}`;
  await json(api.post('/v1/attributes', { data: { appliesTo: 'customer', key, label, type: 'list', options: ['gold', 'silver'] } }));
  const gold = await inboundEmail(api, email, 'Gina Gold <gina@example.com>', 'Gold question', 'Hello');
  await inboundEmail(api, email, 'Sam Silver <sam@example.com>', 'Silver question', 'Hi');
  const conv = await json(api.get(`/v1/conversations/${gold.conversationId}`));
  await json(api.put(`/v1/customers/${conv.customer.id}/attributes`, { data: { values: { [key]: 'gold' } } }));

  await signIn(page);
  await useStore(page, store.id);
  await page.goto('/inbox');
  const items = page.locator('.list .item');
  await expect(items).toHaveCount(2);
  await page.getByRole('button', { name: 'Filter' }).click();
  await page.getByRole('button', { name: 'Attribute condition' }).click();
  const cond = page.locator('.cond').last();
  await cond.locator('.attr').click();
  await page.keyboard.type(label);
  await page.getByRole('option', { name: label }).click();
  await cond.locator('.val').click();
  await page.getByRole('option', { name: 'gold', exact: true }).click();
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText('Gina');

  await page.getByRole('button', { name: 'Save as view' }).click();
  await page.locator('.el-message-box input').fill(`Gold ${stamp}`);
  await page.locator('.el-message-box').getByRole('button', { name: 'OK' }).click();
  await expect
    .poll(async () => (await json(api.get('/v1/views'))).find((v: any) => v.name === `Gold ${stamp}`)?.filters.attributes)
    .toEqual([{ target: 'customer', key, op: 'eq', value: 'gold' }]);
});
