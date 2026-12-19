import { expect, test } from '@playwright/test';
import { adminApi, inboundEmail, json, seedStore, signIn, useStore } from './helpers';

test('copilot: a suggested reply goes into the reply box, rendered', async ({ page }) => {
  const api = await adminApi();
  const stamp = Date.now();
  const { store, email } = await seedStore(api, `E2E copilot ${stamp}`);
  await json(api.post('/v1/macros', { data: { storeId: store.id, name: `Parcel marked delivered ${stamp}`, body: 'Hi {{customer.first_name}}, the carrier marked it delivered. Could you check with neighbours?' } }));
  const { conversationId } = await inboundEmail(api, email, 'Ivo Test <ivo@example.com>', 'Parcel', 'My parcel shows delivered but it never arrived.');

  await signIn(page);
  await useStore(page, store.id);
  await page.goto(`/inbox/${conversationId}`);
  const card = page.locator('.copilot');
  await expect(card).toContainText('Next step');
  await card.getByRole('button', { name: new RegExp(`Parcel marked delivered ${stamp}`) }).click();
  await expect(page.locator('.composer textarea')).toHaveValue('Hi Ivo, the carrier marked it delivered. Could you check with neighbours?');
});
