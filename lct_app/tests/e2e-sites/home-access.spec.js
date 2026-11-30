// Test intent (tests/intent/sites-e2e.md):
// - A guest's first visit to Home on the Site is not interrupted: the account panel never
//   opens by itself (not even briefly), while a compact Sign in control stays visible.
// - Asking opens the panel with a way to sign in and the Privacy link (#267 moved it off the
//   compact control into the open panel).
// - The Site shows no door that does nothing (Bookmarks is not built).
import { test, expect } from '@playwright/test';
import { mockSiteApi, recordAppearances } from './siteApi.js';

test('a guest lands on Home without an uninvited sign-in panel', async ({ page }) => {
  const site = await mockSiteApi(page);
  const seen = await recordAppearances(page, [{ name: 'account panel', selector: '[aria-label="Close site access"]' }]);
  await page.goto('/');

  const access = page.getByRole('complementary', { name: 'Site access' });
  const signIn = access.getByRole('button', { name: 'Sign in' });
  await expect(signIn).toBeVisible();
  await expect(signIn).toHaveAttribute('aria-expanded', 'false');
  await expect(access.getByRole('link', { name: 'Privacy' })).toHaveCount(0);
  // Home itself has rendered (Settings is a door on every Site Home), so absence below means something.
  await expect(page.getByRole('button', { name: /Settings/ }).first()).toBeVisible();
  await expect(page.getByText(/Bookmarks/)).toHaveCount(0);
  await expect(page.getByLabel(/Bookmarks/)).toHaveCount(0);
  expect(await seen()).toEqual([]);

  await signIn.click();
  await expect(access.getByRole('link', { name: 'Sign in with ChatGPT' })).toBeVisible();
  await expect(access.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/privacy');
  await page.getByRole('button', { name: 'Close site access' }).click();
  await expect(access.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await site.expectClean();
});
