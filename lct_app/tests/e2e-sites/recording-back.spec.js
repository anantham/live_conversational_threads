// Test intent (tests/intent/sites-e2e.md):
// - Browser Back asks before leaving a recording on /new, and answering "stay" keeps the microphone
//   recording and the address bar on the recording. Saying yes leaves.
// - With saving off, a stopped recording is still only in this tab, so Back asks there too.
// A fake microphone, audio only: nothing is transcribed or sent.
import { test, expect } from '@playwright/test';
import { mockSiteApi } from './siteApi.js';

test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }, permissions: ['microphone'] });

const stop = page => page.getByRole('button', { name: 'Stop recording' });

async function record(page, answers) {
  const site = await mockSiteApi(page);
  await page.addInitScript(() => localStorage.setItem('lct.conversation_retention.v1', 'ephemeral'));
  const asked = [];
  page.on('dialog', dialog => { asked.push(dialog.type()); return answers.shift() ? dialog.accept() : dialog.dismiss(); });
  await page.goto('/');
  await page.getByRole('button', { name: /new conversation|record/i }).first().click();
  await page.waitForURL(/\/new/);
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const transcription = page.locator('input[role=switch]').first();
  await expect(transcription).toBeEnabled();
  if (await transcription.isChecked()) await transcription.evaluate(element => element.click());
  await expect(transcription).not.toBeChecked();
  await page.getByRole('button', { name: 'Close tools' }).first().click();
  await page.getByRole('button', { name: 'Start session' }).click();
  const consent = page.locator('dialog');
  await consent.locator('input[type=checkbox]').first().check();
  await consent.getByRole('button', { name: /^Start/ }).click();
  await expect(stop(page)).toBeVisible({ timeout: 10_000 });
  // Stop also shows while the microphone is starting, when there is nothing to lose yet.
  await expect(page.getByText('Waiting for microphone access.')).toHaveCount(0, { timeout: 10_000 });
  await page.locator('main').evaluate(element => { element.dataset.sameRecording = 'yes'; }); // a remount would lose this
  return { site, asked };
}

test('Back asks while recording; staying keeps recording, leaving leaves', async ({ page }) => {
  const { site, asked } = await record(page, [false, false, true]);
  for (const times of [1, 2]) {
    await page.evaluate(() => history.back());
    await expect.poll(() => asked.length).toBe(times);
    await expect(page).toHaveURL(/\/new$/);
    await page.waitForTimeout(500); // long enough for a late remount to show
    await expect(page.locator('main[data-same-recording=yes]')).toHaveCount(1);
    await expect(stop(page)).toBeVisible();
  }
  expect(asked).toEqual(['confirm', 'confirm']);
  await page.evaluate(() => history.back());
  await expect.poll(() => asked.length).toBe(3);
  await expect(page).toHaveURL(url => url.pathname === '/');
  await expect(stop(page)).toHaveCount(0);
  await site.expectClean();
});

test('Back asks after Stop when the recording is not being saved', async ({ page }) => {
  const { site, asked } = await record(page, [false]);
  await page.waitForTimeout(2500); // some audio to lose
  await stop(page).click();
  await expect(page.getByRole('button', { name: 'Start session' })).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual(['confirm']);
  await expect(page).toHaveURL(/\/new$/);
  await page.waitForTimeout(500);
  await expect(page.locator('main[data-same-recording=yes]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Start session' })).toBeVisible();
  await site.expectClean();
});
