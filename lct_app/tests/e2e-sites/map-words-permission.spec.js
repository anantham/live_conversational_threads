// Test intent: tests/intent/map-words-permission.md. The built Site, a fake microphone, a stand-in for Soniox that hears
// one synthetic sentence, and a synthetic personal key saved as the Settings page saves one. No provider is reached.
import { test, expect } from '@playwright/test';
import { fakeMicrophone, openWithOwnKeys as open, ownKeys } from './ownKeysRecording.js';

test.use(fakeMicrophone);
const dialog = page => page.locator('dialog');
const promise = page => dialog(page).getByLabel('I will only record people who have agreed to this.');
const maps = page => dialog(page).getByLabel(/^Make maps while I record \(optional\)/);
const start = page => page.getByRole('button', { name: 'Start session' }).click();
const heard = page => expect(page.getByText('We talk about a synthetic garden').first()).toBeVisible({ timeout: 15_000 });

test('with only personal map keys, no words leave without a yes', async ({ page }) => {
  const { site, sent } = await open(page);
  await start(page); await promise(page).check(); await dialog(page).getByRole('button', { name: 'Start transcription' }).click();
  await heard(page); await page.waitForTimeout(4000); // the first map used to go out within two seconds
  expect(sent).toEqual([]);
  await expect(page.getByText('Live map is off')).toBeVisible();
  await site.expectClean();
});

test('a yes sends them, is remembered, and a new recipient is a new question', async ({ page }) => {
  const { site, sent } = await open(page);
  await start(page);
  await expect(maps(page)).not.toBeChecked();
  await expect(dialog(page)).toContainText('the words so far go to Anthropic (Claude), at most every 25 seconds and 20 times');
  await promise(page).check(); await maps(page).check(); await dialog(page).getByRole('button', { name: 'Start transcription' }).click();
  await heard(page); await expect.poll(() => sent.length, { timeout: 15_000 }).toBe(1);
  expect(sent[0].routes.map(route => route.backend)).toEqual(['anthropic']);
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await page.goto('/new'); await start(page);
  await expect(page.getByRole('button', { name: 'Stop recording' })).toBeVisible(); await expect(dialog(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Stop recording' }).click();
  await expect(page.getByRole('button', { name: 'Start session' })).toBeVisible({ timeout: 15_000 });
  await ownKeys(page, ['anthropic', 'gemini']);
  await page.goto('/new'); await expect(page.getByRole('button', { name: 'Start session' })).toBeEnabled(); await start(page);
  await expect(maps(page)).toBeFocused(); await expect(promise(page)).toHaveCount(0);
  await expect(dialog(page)).toContainText('Anthropic (Claude), Google Gemini through Google AI Studio');
  await site.expectClean();
});

test('the question fits a 320 px screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const { site } = await open(page, ['anthropic', 'gemini']);
  await start(page);
  await dialog(page).getByRole('button', { name: 'Start transcription' }).scrollIntoViewIfNeeded();
  await expect(dialog(page).getByRole('button', { name: 'Start transcription' })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(await dialog(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await site.expectClean();
});
