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
async function recordOnM5(page, answer, { refuse = null, pcm = false } = {}) {
  // The map panel asks this once there are words. No shared map making: this test is about the recording.
  const site = await mockSiteApi(page, { '/api/cloud/map/status': { body: { enabled: false, available: false } } });
  const slices = [], wavSizes = [];
  const cors = { 'access-control-allow-origin': '*' };
  // Added after siteApi.js's own route, so it is asked first. Anything else still reaches that one, which refuses it.
  await page.route(url => url.hostname.endsWith('.ts.net'), async route => {
    const request = route.request(), { pathname } = new URL(request.url());
    if (request.method() === 'GET' && pathname === '/health') {
      return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ status: 'healthy', engine: 'stand-in' }) });
    }
    if (request.method() !== 'POST' || pathname !== '/v1/audio/transcriptions') return route.fallback();
    const body = request.postDataBuffer();
    const file = /filename="(slice|window)-(\d+)\.(\w+)"/.exec(body.toString('latin1'));
    const number = Number(file?.[2]);
    if (file?.[1] === 'window') {
      const wav = body.indexOf('RIFF');
      wavSizes.push(wav < 0 || body.toString('ascii', wav + 8, wav + 12) !== 'WAVE' ? null : body.readUInt32LE(wav + 40));
    }
    slices.push(number);
    // FluidAudio's own words for a slice under 300 ms, whatever its real length: what the page does with them is the test.
    if (number === refuse) {
      return route.fulfill({ status: 500, headers: cors, contentType: 'application/json', body: JSON.stringify({ error: 'transcription failed: Invalid audio data provided. Must be at least 300ms of 16kHz audio.' }) });
    }
    return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ segments: [{ start: 0, end: 5, text: `Words of slice ${number}.`, speaker: 'SPEAKER_00' }] }) });
  });
  await page.addInitScript(pcm => {
    localStorage.setItem('lct.conversation_retention.v1', pcm ? 'local' : 'ephemeral');
    if (!pcm) {
      // These cases exercise the independent compressed-slice fallback and its short-clip refusal rules.
      window.AudioContext = undefined;
      window.webkitAudioContext = undefined;
    }
    const devices = navigator.mediaDevices, open = devices.getUserMedia.bind(devices);
    window.__tracks = [];
    window.__recordings = [];
    // window.__when[n] runs when slice n starts recording: a press timed from a test would be too late or too early.
    window.__when = {};
    const start = MediaRecorder.prototype.start;
    MediaRecorder.prototype.start = function (...given) {
      start.apply(this, given);
      window.__recordings.push(given);
      window.__when[window.__recordings.length]?.();
    };
    devices.getUserMedia = async wanted => {
      const stream = await open(wanted);
      window.__tracks.push(...stream.getTracks());
      return stream;
    };
  }, pcm);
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
  return { site, asked, slices, wavSizes };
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

test('M5 PCM sends WAV windows, keeps one playable archive, and reopens it from local storage', async ({ page }) => {
  test.setTimeout(60_000);
  const { site, slices, wavSizes } = await recordOnM5(page, () => false, { pcm: true });
  await expect.poll(() => wavSizes.length, { timeout: 24_000 }).toBeGreaterThanOrEqual(2);
  expect(wavSizes.slice(0, 2)).toEqual([224000, 224000]);
  expect(slices.slice(0, 2)).toEqual([1, 2]);
  expect(await page.evaluate(() => window.__recordings)).toEqual([[1000]]);
  await stop(page).click();
  await finished(page);
  await expect.poll(() => microphones(page)).toEqual(['ended']);
  await expect.poll(() => sliceWords(page)).toEqual(expect.arrayContaining([1, 2]));
  await expect(page).toHaveURL(/\/new\?local=/);
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await expect(page.getByText('Saved on this device', { exact: true })).toBeVisible();
  await page.reload();
  await expect.poll(() => sliceWords(page)).toEqual(expect.arrayContaining([1, 2]));
  await page.getByRole('button', { name: 'More options' }).click();
  await page.getByRole('button', { name: 'Files & export' }).click();
  const archive = page.getByRole('region', { name: 'Recorded audio', exact: true });
  await expect(archive.locator('audio')).toHaveCount(1);
  await expect.poll(() => archive.locator('audio').evaluate(el => el.readyState)).toBeGreaterThan(0);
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

// Stop or Pause just after a cut leaves a sliver, which the server may refuse as too short (#304). The browser's
// own question stops this page's timers, so a Back that is declined moves the cut. Neither may lose a slice, hide a
// real loss, or report one that did not happen.
const whenSlice = (page, number, afterMs, what) => page.evaluate(([n, ms, name]) => {
  const act = name === 'back' ? () => history.back() : () => document.querySelector(`button[aria-label="${name}"]`).click();
  const later = () => setTimeout(act, ms);
  if (n === 1) later(); else window.__when[n] = later; // the first slice is already recording
}, [number, afterMs, what]);
const gapAlert = page => page.getByText(/could not be transcribed/);
const finished = page => expect(page.getByRole('button', { name: 'Start session' })).toBeVisible({ timeout: 25_000 });

test('Stop just after a cut: the refused sliver is no gap, and Back still asks', async ({ page }) => {
  test.setTimeout(60_000);
  const { site, asked, slices } = await recordOnM5(page, () => false, { refuse: 2 });
  await whenSlice(page, 2, 100, 'Stop recording');
  await finished(page);
  expect(slices).toEqual([1, 2]); // sent once, not again
  expect(await sliceWords(page)).toEqual([1]);
  await expect(gapAlert(page)).toHaveCount(0);
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual(['confirm']);
  await expect(page).toHaveURL(/\/new$/);
  expect(await sliceWords(page)).toEqual([1]);
  await site.expectClean();
});

test('Pause just after a cut: the refused sliver is no gap, and the recording goes on', async ({ page }) => {
  test.setTimeout(60_000);
  const { site, asked, slices } = await recordOnM5(page, () => false, { refuse: 2 });
  await whenSlice(page, 2, 100, 'Pause recording');
  const resume = page.getByRole('button', { name: 'Resume recording' });
  await expect(resume).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => history.back());
  await expect.poll(() => asked).toEqual(['confirm']);
  await resume.click();
  await page.waitForTimeout(1500);
  await stop(page).click();
  await finished(page);
  expect(slices).toEqual([1, 2, 3]);
  expect(await sliceWords(page)).toEqual([1, 3]);
  await expect(gapAlert(page)).toHaveCount(0);
  await site.expectClean();
});

test('a Back declined across the cut: the late slice keeps its words, and the sliver after it is no gap', async ({ page }) => {
  test.setTimeout(60_000);
  const { site, asked, slices } = await recordOnM5(page, () => false, { refuse: 2 });
  await whenSlice(page, 2, 100, 'Stop recording');
  await whenSlice(page, 1, 5000, 'back'); // open for 1.5 s, so the cut due at 6 s happens after the answer
  await expect.poll(() => asked, { timeout: 15_000 }).toEqual(['confirm']);
  await finished(page);
  expect(slices).toEqual([1, 2]);
  expect(await sliceWords(page)).toEqual([1]);
  await expect(gapAlert(page)).toHaveCount(0);
  await site.expectClean();
});

test('a slice that recorded on while Back was being declined is no sliver: refused, it is reported', async ({ page }) => {
  test.setTimeout(60_000);
  const { site, asked, slices } = await recordOnM5(page, () => false, { refuse: 2 });
  await whenSlice(page, 2, 100, 'back');
  await expect.poll(() => asked, { timeout: 15_000 }).toEqual(['confirm']);
  await stop(page).click({ timeout: 4000 });
  await finished(page);
  expect(slices).toEqual([1, 2, 2]); // sent again at Stop
  expect(await sliceWords(page)).toEqual([1]);
  await expect(gapAlert(page)).toBeVisible();
  await site.expectClean();
});
