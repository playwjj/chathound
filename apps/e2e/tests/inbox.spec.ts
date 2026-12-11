import { expect, test } from '@playwright/test';
import { adminApi, inboundEmail, seedStore, signIn, useStore } from './helpers';

test.describe('agent console', () => {
  test('sign in, open an email conversation, reply and add a note', async ({ page }) => {
    const api = await adminApi();
    const { store, email } = await seedStore(api, `E2E inbox ${Date.now()}`);
    const { conversationId } = await inboundEmail(api, email, 'Nora Test <nora@example.com>', 'Wrong colour', 'I ordered blue, got green.');

    await signIn(page);
    await useStore(page, store.id);
    await page.goto(`/inbox/${conversationId}`);
    await expect(page.locator('.timeline')).toContainText('I ordered blue, got green.');
    await expect(page.locator('.panel')).toContainText('nora@example.com');

    const box = page.locator('.composer textarea');
    await box.fill('Sorry about that, a blue one is on its way.');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.locator('.msg.out')).toContainText('a blue one is on its way');

    await page.getByRole('button', { name: 'Private note' }).click();
    await box.fill('Check stock of blue M');
    await page.getByRole('button', { name: 'Add note' }).click();
    await expect(page.locator('.msg.note')).toContainText('Check stock of blue M');
  });

  test('keyboard shortcuts help opens with ?', async ({ page }) => {
    await signIn(page);
    await page.goto('/inbox');
    await page.locator('body').click({ position: { x: 900, y: 300 } });
    await page.keyboard.press('?');
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  });

  test('a failing channel shows the system health banner', async ({ page }) => {
    const api = await adminApi();
    const { store } = await seedStore(api, `E2E health ${Date.now()}`);
    const name = `Broken ${Date.now()}`;
    const broken = await (await api.post(`/v1/stores/${store.id}/channels`, { data: { kind: 'email', name, settings: { address: '' } } })).json();
    const { conversationId } = await inboundEmail(api, { ...broken, settings: { address: 'x@e2e.test' } }, 'ola@example.com', 'Hi', 'hello');
    await api.post(`/v1/conversations/${conversationId}/reply`, { data: { text: 'hi' } });
    await expect.poll(async () => (await (await api.get('/v1/system/health/summary')).json()).errors, { timeout: 15_000 }).toBeGreaterThan(0);
    await signIn(page);
    await page.goto('/inbox');
    await expect(page.locator('.health-bar')).toBeVisible();
    await page.locator('.health-bar').click();
    await expect(page.getByText(`Replies could not be sent from "${name}"`)).toBeVisible();
  });
});
