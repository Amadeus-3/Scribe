import { test, expect } from '@playwright/test';

// Checks that need no account and no AI: the app boots, the dashboard is
// closed to visitors, and client links fail closed.
test('signed-out visitors can preview the studio and reach sign-in', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/welcome$/);
  await expect(page).toHaveTitle('Plurafold — AI content studio');
  await expect(page.getByRole('banner').getByRole('link', { name: 'Plurafold home' })).toHaveText(
    'Plurafold',
  );
  await expect(page.getByRole('heading', { level: 1 })).toContainText('One idea.');
  await page.getByRole('button', { name: 'Preview Article' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/login/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('the dashboard and its files stay closed to visitors', async ({ page, request }) => {
  for (const path of ['/calendar', '/calendar/share', '/inbox', '/assets', '/guide']) {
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
  // Clients see the brand the content is for, never the tool behind it.
  expect(await page.content()).not.toContain('Plurafold');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('href', 'data:,');

  const response = await request.get(address);
  expect(response.headers()['referrer-policy']).toBe('no-referrer');
  expect(response.headers()['x-robots-tag']).toContain('noindex');
  const file = await request.get(`/api/client/${'x'.repeat(43)}/media/anything`);
  expect(file.status()).toBe(404);
});

test('mobile visitors can explore formats and step through the overview without autoplay', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/welcome');
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.getByText('Formats', { exact: true }).click();
  await page.getByRole('button', { name: 'Slide deck' }).click();
  await expect(page.getByRole('dialog', { name: 'Slide deck' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog', { name: 'Social post' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Watch overview' }).click();
  await expect(page.getByRole('button', { name: 'Play overview' })).toBeVisible();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page.getByRole('dialog', { name: 'Build the campaign.' })).toBeVisible();
});
