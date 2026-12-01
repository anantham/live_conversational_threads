// Test intent: tests/intent/recording-says-its-limit.md. The built Site with a fake microphone and the browser's clock
// moved by hand. Audio only, so nothing is transcribed or sent.
import { test, expect } from '@playwright/test';
import { mockSiteApi } from './siteApi.js';

test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }, permissions: ['microphone'] });
const stop = page => page.getByRole('button', { name: 'Stop recording' });
const status = (page, text) => page.locator('[role=status]').filter({ hasText: text });

async function record(page) {
  await page.clock.install();
  const site = await mockSiteApi(page, { '/api/cloud/soniox/status': { body: { enabled: false, audience: 'public', max_session_seconds: 300 } } });
  await page.goto('/new');
  await page.getByRole('button', { name: 'Start session' }).click();
  const dialog = page.locator('dialog');
  await expect(dialog.locator('#recording-consent-limit')).toContainText('The recording stops by itself after at most 5 minutes or 2 MiB of audio.');
  await dialog.locator('input[type=checkbox]').check();
  await dialog.getByRole('button', { name: 'Start recording' }).click();
  await expect(page.getByText(/^4:5\d left$/)).toBeVisible();
  return site;
}

test('the time left is shown, warned about, and the end says that the rest was not recorded', async ({ page }) => {
  const site = await record(page);
  await page.clock.runFor(200_000);
  await expect(page.getByText(/^1:\d\d left$/)).toBeVisible();
  await page.clock.runFor(60_000);
  await expect(page.getByText(/^0:[345]\d left, then recording stops$/)).toBeVisible();
  await expect(status(page, '1 minute or less left. The recording then stops by itself')).toHaveCount(1);
  await page.clock.runFor(45_000);
  await expect(page.locator('footer').getByText('Recording stopped at its time limit. Nothing after that was recorded.')).toBeInViewport({ ratio: 1, timeout: 15_000 });
  await expect(status(page, 'Recording stopped at its time limit.')).toHaveCount(1);
  await expect(page.getByText('Recording complete.')).toHaveCount(0);
  await expect(stop(page)).toHaveCount(0);
  await expect(page.getByText(/left, then recording stops/)).toHaveCount(0);
  await site.expectClean();
});

test('it stands still while paused and does not start again on Resume', async ({ page }) => {
  const site = await record(page);
  await page.clock.runFor(100_000);
  await page.getByRole('button', { name: 'Pause recording' }).click();
  await expect(page.getByRole('button', { name: 'Resume recording' })).toBeVisible({ timeout: 15_000 });
  const left = () => page.getByText(/^\d:\d\d left$/).innerText();
  const paused = await left();
  await page.clock.runFor(400_000);
  expect(await left()).toBe(paused);
  await page.getByRole('button', { name: 'Resume recording' }).click();
  await expect(page.getByRole('button', { name: 'Pause recording' })).toBeVisible({ timeout: 15_000 });
  expect((await left()).startsWith('3:')).toBe(true);
  await stop(page).click();
  await expect(status(page, 'Recording complete.')).toBeVisible({ timeout: 15_000 });
  await site.expectClean();
});

test('at 320 px the warning is whole and the controls stay on the screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const site = await record(page);
  await page.clock.runFor(260_000);
  await expect(page.getByText(/left, then recording stops$/)).toBeInViewport({ ratio: 1 });
  await expect(stop(page)).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await site.expectClean();
});
