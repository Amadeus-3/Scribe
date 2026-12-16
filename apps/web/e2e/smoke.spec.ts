import { test, expect } from '@playwright/test';

// Checks that need no account and no AI: the app boots, the dashboard is
// closed to visitors, and client links fail closed.
test('signed-out visitors land on the sign-in page', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('the dashboard and its files stay closed to visitors', async ({ page, request }) => {
  for (const path of ['/calendar', '/calendar/share', '/inbox', '/assets']) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/\/login/);
  }
  const media = await request.get('/api/media/anything', { maxRedirects: 0 });
  expect(media.status()).not.toBe(200);
});

test('an unknown client link shows one neutral message and hides itself', async ({
  page,
  request,
}) => {
  const address = `/client/${'x'.repeat(43)}`;
  await page.goto(address);
  await expect(page.getByRole('heading', { name: 'This link is not active' })).toBeVisible();
  await expect(page).toHaveTitle('Content for your approval');

  const response = await request.get(address);
  expect(response.headers()['referrer-policy']).toBe('no-referrer');
  expect(response.headers()['x-robots-tag']).toContain('noindex');
  const file = await request.get(`/api/client/${'x'.repeat(43)}/media/anything`);
  expect(file.status()).toBe(404);
});
