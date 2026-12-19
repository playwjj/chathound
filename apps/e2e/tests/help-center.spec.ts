import { expect, test } from '@playwright/test';
import { adminApi, BASE, json, seedStore, signIn, useStore } from './helpers';

test('help center: published articles are suggested in the widget and served as a public page', async ({ page }) => {
  const api = await adminApi();
  const stamp = Date.now();
  const { store, widget } = await seedStore(api, `E2E help ${stamp}`);
  const article = await json(api.post('/v1/kb/articles', { data: { storeId: store.id, title: 'How returns work', body: 'Send items back within **30 days**.\n\n- Free return label\n- Refund in 5 days', isPublic: true, category: 'Returns' } }));
  await json(api.post('/v1/kb/articles', { data: { storeId: store.id, title: 'Internal refund playbook', body: 'Managers approve refunds over 200.' } }));
  const slug = `e2e-help-${stamp}`;
  await json(api.put(`/v1/help-center?storeId=${store.id}`, { data: { slug, enabled: true } }));

  await page.route('http://127.0.0.1:3399/', (route) =>
    route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><body><h1>Shop</h1><script src="${BASE}/widget/widget.js" data-channel="${widget.publicKey}" async></script></body></html>` }),
  );
  await page.goto('http://127.0.0.1:3399/');
  const w = page.locator('#chathound-widget');
  await w.locator('.l').click();
  // Before writing: the most read articles.
  const help = w.locator('.hp');
  await expect(help).toContainText('How returns work');
  await expect(help).not.toContainText('Internal');
  // Typing a question searches; opening an article hides the composer.
  await w.locator('textarea').last().fill('how do I return my order');
  await expect(help).toContainText('These articles might help');
  await help.getByRole('button', { name: /How returns work/ }).click();
  const view = w.locator('.ar');
  await expect(view.locator('strong')).toHaveText('30 days');
  await expect(w.locator('.c')).toBeHidden();
  await view.getByRole('button', { name: 'Yes, thanks' }).click();
  await expect(view).toContainText('Glad it helped');
  await view.getByRole('button', { name: /Back/ }).click();
  await expect(w.locator('.c')).toBeVisible();

  await expect.poll(async () => (await json(api.get(`/v1/help-center/report?storeId=${store.id}`))).totals.deflections).toBe(1);

  // The public page.
  await page.goto(`${BASE}/help/${slug}`);
  await expect(page.getByRole('heading', { name: 'Returns' })).toBeVisible();
  await page.getByRole('link', { name: 'How returns work' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('How returns work');
  await page.getByRole('button', { name: 'Yes' }).click();
  await expect(page.getByText('Thanks for your feedback')).toBeVisible();
  await page.getByRole('searchbox').fill('refund');
  await page.getByRole('searchbox').press('Enter');
  await expect(page.getByText(/result/)).toBeVisible();
  await expect(page.locator('main')).not.toContainText('Internal refund playbook');
  expect(article.slug).toBe('how-returns-work');
});

test('help center: a search with no results becomes a published article', async ({ page }) => {
  const api = await adminApi();
  const stamp = Date.now();
  const { store } = await seedStore(api, `E2E help loop ${stamp}`);
  await json(api.post('/v1/kb/articles', { data: { storeId: store.id, title: 'Shipping times', body: 'We ship in 2 days.', isPublic: true } }));
  const slug = `e2e-loop-${stamp}`;
  await json(api.put(`/v1/help-center?storeId=${store.id}`, { data: { slug, enabled: true } }));

  // A visitor looks for something that is not there.
  await page.goto(`${BASE}/help/${slug}?q=gift%20wrapping`);
  await expect(page.locator('main')).toContainText('No articles match');
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);

  await signIn(page);
  await useStore(page, store.id);
  await page.goto('/settings/help');
  const miss = page.locator('.miss', { hasText: 'gift wrapping' });
  await expect(miss).toContainText('1');
  await miss.getByRole('button', { name: 'Write an article' }).click();
  const dialog = page.getByRole('dialog', { name: 'New article' });
  await expect(dialog.getByRole('textbox').first()).toHaveValue('gift wrapping');
  await expect(dialog.getByRole('button', { name: /Draft with AI/ })).toBeVisible();
  await dialog.getByRole('textbox').first().fill('Gift wrapping');
  await dialog.locator('textarea').fill('Add gift wrapping at checkout for **$3**.');
  await dialog.getByText('Publish to the help center and the chat widget').click();
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toBeHidden();

  await page.goto(`${BASE}/help/${slug}?q=gift%20wrapping`);
  await page.getByRole('link', { name: 'Gift wrapping' }).click();
  await expect(page.locator('article strong')).toHaveText('$3');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', new RegExp(`/help/${slug}/a/gift-wrapping$`));
  const sitemap = await page.request.get(`${BASE}/help/${slug}/sitemap.xml`);
  expect(await sitemap.text()).toContain(`/help/${slug}/a/gift-wrapping`);
});
