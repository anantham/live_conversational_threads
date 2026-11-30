// Test intent (tests/intent/sites-e2e.md):
// - Browser Back asks before leaving a recording on /new, and answering "stay" keeps the microphone
//   recording and the address bar on the recording. Saying yes leaves.
// - With saving off, a stopped recording is still only in this tab, so Back asks there too.
// - The same for an M5 live recording: staying keeps the microphone and every slice, and a link asks once.
// A fake microphone. The first two tests record audio only, so nothing is transcribed or sent; the M5 ones
// send the fake microphone's slices to a stand-in inside the test.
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

// A stand-in for the M5 speech server, with the fake microphone. Each 6 s slice is answered with its own words,
// so a lost, repeated or reordered slice shows in the transcript.
async function recordOnM5(page, answer) {
  // The map panel asks this once there are words. No shared map making: this test is about the recording.
  const site = await mockSiteApi(page, { '/api/cloud/map/status': { body: { enabled: false, available: false } } });
  const slices = [];
  const cors = { 'access-control-allow-origin': '*' };
  // Added after siteApi.js's own route, so it is asked first. Anything else still reaches that one, which refuses it.
  await page.route(url => url.hostname.endsWith('.ts.net'), async route => {
    const request = route.request(), { pathname } = new URL(request.url());
    if (request.method() === 'GET' && pathname === '/health') {
      return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ status: 'healthy', engine: 'stand-in' }) });
    }
    if (request.method() !== 'POST' || pathname !== '/v1/audio/transcriptions') return route.fallback();
    const number = Number(/filename="slice-(\d+)\./.exec(request.postDataBuffer().toString('latin1'))[1]);
    slices.push(number);
    return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ segments: [{ start: 0, end: 5, text: `Words of slice ${number}.`, speaker: 'SPEAKER_00' }] }) });
  });
  await page.addInitScript(() => {
    localStorage.setItem('lct.conversation_retention.v1', 'ephemeral');
    const devices = navigator.mediaDevices, open = devices.getUserMedia.bind(devices);
    window.__tracks = [];
    devices.getUserMedia = async wanted => { const stream = await open(wanted); window.__tracks.push(...stream.getTracks()); return stream; };
  });
  const asked = [];
  page.on('dialog', async dialog => {
    asked.push(dialog.type());
    // Left open for a while: the browser's question holds the page up, as a person reading it would.
    await new Promise(resolve => setTimeout(resolve, 1500));
    return answer() ? dialog.accept() : dialog.dismiss();
  });
  await page.goto('/');
  await page.getByRole('button', { name: /new conversation|record/i }).first().click();
  await page.waitForURL(/\/new/);
  await expect(page.getByRole('button', { name: /^Live transcription: / })).toBeVisible();
  await page.getByRole('button', { name: 'Start session' }).click();
  const consent = page.locator('dialog');
  await expect(page.locator('#recording-consent-destination')).toContainText('your M5 Tailnet speech server');
  await consent.locator('input[type=checkbox]').first().check();
  await consent.getByRole('button', { name: 'Start transcription' }).click();
  await expect(page.getByText('Recording with live M5 Tailnet transcription.')).toHaveCount(1, { timeout: 10_000 });
  await page.locator('main').evaluate(element => { element.dataset.sameRecording = 'yes'; });
  return { site, asked, slices };
}

const microphones = page => page.evaluate(() => window.__tracks.map(track => track.readyState));
const sliceWords = page => page.getByRole('region', { name: 'Transcript history' }).innerText()
  .then(text => [...text.matchAll(/Words of slice (\d+)\./g)].map(match => Number(match[1])));

test('an M5 live recording: declining Back keeps the microphone and every slice; accepting closes it', async ({ page }) => {
  test.setTimeout(90_000);
  let leave = false;
  const { site, asked, slices } = await recordOnM5(page, () => leave);
  await page.waitForTimeout(2000); // in the middle of the first slice
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual(['confirm']);
  await expect(page).toHaveURL(/\/new$/);
  await page.waitForTimeout(500);
  await expect(page.locator('main[data-same-recording=yes]')).toHaveCount(1);
  expect(await microphones(page)).toEqual(['live']);

  // Again with words on the page, after a slice has come back.
  await expect.poll(() => sliceWords(page), { timeout: 20_000 }).toEqual([1]);
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual(['confirm', 'confirm']);
  await expect(page).toHaveURL(/\/new$/);
  await expect.poll(() => sliceWords(page), { timeout: 20_000 }).toEqual([1, 2]);
  expect(await microphones(page)).toEqual(['live']); // the same one: it was never opened again

  // Paused: the microphone is off, and the recording is still only in this tab.
  await page.getByRole('button', { name: 'Pause recording' }).click();
  await expect(page.getByRole('button', { name: 'Resume recording' })).toBeVisible();
  expect(await microphones(page)).toEqual(['ended']);
  await page.evaluate(() => history.back());
  await expect.poll(() => asked.length).toBe(3);
  await expect(page).toHaveURL(/\/new$/);
  expect(await microphones(page)).toEqual(['ended']); // declining did not open it
  await page.getByRole('button', { name: 'Resume recording' }).click();
  await expect(page.getByText('Recording with live M5 Tailnet transcription.')).toHaveCount(1);
  await page.waitForTimeout(1500);

  await stop(page).click();
  await expect(page.getByRole('button', { name: 'Start session' })).toBeVisible({ timeout: 25_000 });
  const spoken = await sliceWords(page);
  expect(spoken).toEqual([1, 2, 3, 4]); // 3 ended at Pause, 4 at Stop: none lost, repeated or out of order
  expect(slices).toEqual(spoken);
  await expect(page.getByRole('alert')).toHaveCount(0); // no gap reported
  await page.evaluate(() => history.back());
  await expect.poll(() => asked.length).toBe(4);
  await expect(page).toHaveURL(/\/new$/);
  expect(await sliceWords(page)).toEqual(spoken);

  // A new recording, and this time the answer is yes.
  leave = true;
  await page.getByRole('button', { name: 'Start session' }).click();
  await expect.poll(() => asked.length).toBe(5); // it replaces the recording in this tab
  await expect.poll(() => microphones(page), { timeout: 10_000 }).toEqual(['ended', 'ended', 'live']);
  await page.evaluate(() => history.back());
  await expect.poll(() => asked.length).toBe(6);
  await expect(page).toHaveURL(url => url.pathname === '/');
  await expect.poll(() => microphones(page)).toEqual(['ended', 'ended', 'ended']); // the address changes before the page goes
  expect(asked).toEqual(Array(6).fill('confirm'));
  await site.expectClean();
});

test('a link out of an M5 live recording asks once', async ({ page }) => {
  let leave = false;
  const { site, asked } = await recordOnM5(page, () => leave);
  const home = page.getByRole('link', { name: 'Back to home' });
  await home.click();
  await expect.poll(() => asked).toEqual(['confirm']);
  await expect(page.locator('main[data-same-recording=yes]')).toHaveCount(1);
  expect(await microphones(page)).toEqual(['live']);
  leave = true;
  await home.click();
  await expect(page).toHaveURL(url => url.pathname === '/');
  await page.waitForTimeout(500);
  expect(asked).toEqual(['confirm', 'confirm']); // one for each click, none from history or beforeunload
  await expect.poll(() => microphones(page)).toEqual(['ended']);
  await site.expectClean();
});
