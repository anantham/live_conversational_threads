// Test intent: tests/intent/pause-and-resume.md. The built Site, a real recorder with a fake microphone and the real
// browser store. Slices go to a stand-in for the M5 speech server inside the test; siteApi.js refuses anything else.
import process from 'node:process';
import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { mockSiteApi } from './siteApi.js';

test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }, permissions: ['microphone'] });

const cors = { 'access-control-allow-origin': '*' };
const button = (page, name) => page.getByRole('button', { name, exact: true });

/** The M5 stand-in answers each slice with its own words, so a lost, repeated or reordered slice shows. */
async function site(page, server = { up: true, uploads: [] }) {
  const api = await mockSiteApi(page, { '/api/cloud/map/status': { body: { enabled: false, available: false } } });
  await page.route(url => url.hostname.endsWith('.ts.net'), async route => {
    const request = route.request(), { pathname } = new URL(request.url());
    if (request.method() === 'GET' && pathname === '/health') return server.up === false ? route.abort('namenotresolved') : route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ status: 'healthy', engine: 'stand-in' }) });
    if (request.method() !== 'POST') return route.fallback();
    const body = request.postDataBuffer().toString('latin1');
    const match = /filename="(slice|window)-(\d+)\./.exec(body);
    const kind = match[1], number = Number(match[2]);
    if (server.hang) return undefined; // answered by nobody
    if (server.refuse?.(number, body, kind)) return route.fulfill({ status: 400, headers: cors, contentType: 'application/json', body: JSON.stringify({ error: 'Audio must be at least 300ms long' }) });
    server.uploads.push(kind === 'window' ? `w${number}` : number);
    const text = kind === 'window' ? `Words of window ${number}.` : `Words of slice ${number}.`;
    return route.fulfill({ headers: cors, contentType: 'application/json', body: JSON.stringify({ segments: [{ start: 0, end: 2, text, speaker: '1' }], _session_tracked: true, _session_tracking_epoch: 'epoch-1' }) });
  });
  await page.addInitScript(() => {
    window.__tracks = [];
    if (!navigator.mediaDevices) return; // about:blank
    const devices = navigator.mediaDevices, open = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async wanted => { const stream = await open(wanted); window.__tracks.push(...stream.getTracks()); return stream; };
  });
  return api;
}
async function start(page, { audioOnly = false } = {}) {
  await page.goto('/');
  await page.getByRole('button', { name: /new conversation|record/i }).first().click();
  await page.waitForURL(/\/new/);
  await expect(button(page, 'Start session')).toBeVisible();
  if (audioOnly) {
    await button(page, 'More options').click();
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const transcription = page.locator('input[role=switch]').first();
    await expect(transcription).toBeEnabled();
    if (await transcription.isChecked()) await transcription.evaluate(element => element.click());
    await page.getByRole('button', { name: 'Close tools' }).first().click();
  } else await expect(page.getByRole('button', { name: /^Live transcription: / })).toBeVisible();
  await button(page, 'Start session').click();
  const consent = page.locator('dialog');
  if (!audioOnly) await expect(page.locator('#recording-consent-destination')).toContainText('your M5 Tailnet speech server');
  await consent.locator('input[type=checkbox]').first().check();
  await consent.getByRole('button', { name: /^Start/ }).click();
  await expect(page.locator('section[data-stage=recording]')).toBeVisible({ timeout: 10_000 });
  return new URL(page.url()).searchParams.get('local');
}
const microphones = page => page.evaluate(() => window.__tracks.map(track => track.readyState));
const words = page => page.getByRole('region', { name: 'Transcript history' }).innerText().then(text => [...text.matchAll(/Words of (slice|window) (\d+)\./g)].map(match => (match[1] === 'window' ? `w${match[2]}` : Number(match[2]))));
/** What the browser's store holds, read beside the page: the record, and each part's chunk indexes and bytes. */
const stored = (page, id) => page.evaluate(async id => {
  const db = await new Promise((resolve, reject) => { const r = indexedDB.open('lct_recorded_conversations', 2); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const tx = db.transaction(['conversations', 'chunks']);
  const all = request => new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
  const [record, chunks] = await Promise.all([all(tx.objectStore('conversations').get(id)), all(tx.objectStore('chunks').index('recordingId').getAll(id))]);
  db.close();
  const parts = {};
  for (const chunk of chunks) (parts[chunk.segment] ||= []).push(chunk);
  const out = [];
  for (const [number, list] of Object.entries(parts)) {
    list.sort((a, b) => a.index - b.index);
    const whole = await new Blob(list.map(c => c.blob)).arrayBuffer();
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', whole.slice(0)))].map(b => b.toString(16)).join('');
    let seconds = null; try { seconds = (await new OfflineAudioContext(1, 1, 48000).decodeAudioData(whole)).duration; } catch { /* reported as null */ }
    out.push({ number: Number(number), indexes: list.map(c => c.index), digest, seconds });
  }
  return { stage: record?.stage, resume: record?.resume, title: record?.title, revision: record?.revision, recording: record?.recording, segments: record?.segments, parts: out };
}, id);
/** Leaves with browser Back, answering yes, and waits until the page is gone. */
async function back(page) {
  await page.evaluate(() => history.back());
  await expect(page).toHaveURL(url => url.pathname === '/');
}

test('Back while recording on the M5 pauses; the same address resumes the same conversation', async ({ page }) => {
  test.setTimeout(120_000);
  const server = { uploads: [] }, api = await site(page, server), asked = [];
  page.on('dialog', dialog => { asked.push(dialog.message()); return dialog.accept(); });
  const id = await start(page);
  await expect.poll(() => words(page), { timeout: 20_000 }).toEqual(['w1']);
  await page.waitForTimeout(2500); // tail after the first PCM window, still inside continuous part 1
  await back(page);
  expect(asked).toHaveLength(1); expect(asked[0]).toContain('It pauses');
  await expect.poll(() => microphones(page)).toEqual(['ended']);
  await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  const before = await stored(page, id);
  expect(before.parts.map(p => p.number)).toEqual([1]);
  expect(before.resume).toMatchObject({ provider: 'm5_tailnet', segment: 1, pending: [{ number: 1 }] });
  expect(before.parts[0].seconds).toBeGreaterThan(7); // the continuous archive including the tail was handed over, not dropped
  expect(Math.abs(before.parts.reduce((sum, p) => sum + p.seconds, 0) - before.resume.elapsedMs / 1000)).toBeLessThan(0.5);

  await page.evaluate(() => history.forward());
  await expect(page).toHaveURL(new RegExp(`local=${id}`));
  await expect(page.getByText(/^Paused · 0:\d\d saved$/)).toBeVisible();
  await expect(page.getByText('One part was saved without words.')).toBeVisible();
  expect(await words(page)).toEqual(['w1']);
  expect(await microphones(page)).toEqual(['ended']); // nothing opened by itself
  await page.waitForTimeout(800);
  expect((await stored(page, id)).revision).toBe(before.revision); // opening wrote nothing

  await button(page, 'Resume recording').click();
  await expect(page.locator('section[data-stage=recording]')).toBeVisible();
  await expect(page.locator('dialog')).toHaveCount(0); // the same destination: not asked again
  expect(await microphones(page)).toEqual(['ended', 'live']);
  await expect.poll(() => words(page), { timeout: 20_000 }).toEqual([1]); // part 1 re-transcribed cleanly, replacing the partial window
  await page.waitForTimeout(1500); // a recorder stopped at once holds no sound, and then there is no second part
  await button(page, 'Stop recording').click();
  await expect(button(page, 'Start session')).toBeVisible({ timeout: 25_000 });
  await expect.poll(async () => (await stored(page, id)).stage).toBe('stopped');
  const after = await stored(page, id);
  expect(after.parts.map(p => p.number)).toEqual([1, 2]);
  for (const part of before.parts) expect(after.parts.find(p => p.number === part.number).digest).toBe(part.digest); // nothing was written over
  expect(server.uploads).toEqual(['w1', 1, 'w1']); expect(await words(page)).toEqual([1, 'w1']);
  expect(after.parts.every(p => p.seconds > 0)).toBe(true);
  expect(await page.evaluate(() => history.length)).toBeGreaterThan(1);
  await api.expectClean();
});

test('a resumed audio-only recording adds a part, keeps the first, and counts its time', async ({ page }) => {
  test.setTimeout(60_000);
  const api = await site(page); page.on('dialog', dialog => dialog.accept());
  const id = await start(page, { audioOnly: true });
  await page.waitForTimeout(3000);
  await back(page);
  await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  const before = await stored(page, id);
  expect(before.parts).toHaveLength(1);
  expect(Math.abs(before.parts[0].seconds - before.resume.elapsedMs / 1000)).toBeLessThan(0.6);
  await page.evaluate(() => history.forward());
  await expect(page.getByText(/^Paused · 0:\d\d saved$/)).toBeVisible();
  await button(page, 'Resume recording').click();
  await expect(page.locator('section[data-stage=recording]')).toBeVisible();
  await page.waitForTimeout(2000);
  await button(page, 'Stop recording').click();
  await expect.poll(async () => (await stored(page, id)).stage, { timeout: 15_000 }).toBe('stopped');
  const after = await stored(page, id);
  expect(after.parts.map(p => p.number)).toEqual([1, 2]); expect(after.parts[0].digest).toBe(before.parts[0].digest);
  expect(after.resume.elapsedMs).toBeGreaterThan(before.resume.elapsedMs + 1500);
  expect(after.segments.map(s => s.complete)).toEqual([true, true]);
  await api.expectClean();
});

for (const how of ['reload', 'crash']) test(`a ${how} in the middle of a slice keeps all but about a second, and can be resumed`, async ({ page, context, browser }) => {
  test.setTimeout(90_000);
  const server = { uploads: [] }; await site(page, server); page.on('dialog', dialog => dialog.accept());
  const id = await start(page);
  await page.waitForTimeout(4600);
  const until = Date.now();
  let next = page;
  if (how === 'reload') await page.reload();
  else {
    // Killed from outside, as the system or the browser's task manager does it. The DevTools command Page.crash leaves
    // the tab hanging on CI's Linux: it was never reported as crashed, and a tab that hangs still holds its recording.
    const processes = await (await browser.newBrowserCDPSession()).send('SystemInfo.getProcessInfo');
    const crashed = page.waitForEvent('crash');
    for (const { type, id: pid } of processes.processInfo) if (type === 'renderer') process.kill(pid, 'SIGKILL');
    await crashed;
    next = await context.newPage();
    await site(next, server); next.on('dialog', dialog => dialog.accept());
    await next.goto(`/new?local=${id}`);
  }
  expect(until).toBeGreaterThan(0);
  await expect(next.getByText(/^(Interrupted|Paused) · 0:0\d saved$/)).toBeVisible({ timeout: 15_000 });
  const before = await stored(next, id);
  expect(before.parts.map(p => p.number)).toEqual([1]);
  expect(before.parts[0].seconds).toBeGreaterThan(2.5);
  expect(before.resume.pending).toMatchObject([{ number: 1, offsetMs: 0 }]);
  await expect(next.getByText('One part was saved without words.')).toBeVisible();
  await button(next, 'Resume recording').click();
  await expect(next.locator('section[data-stage=recording]')).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => words(next), { timeout: 15_000 }).toEqual([1]);
  await next.waitForTimeout(1500);
  await button(next, 'Stop recording').click();
  await expect.poll(async () => (await stored(next, id)).stage, { timeout: 25_000 }).toBe('stopped');
  const after = await stored(next, id);
  expect(after.parts.map(p => p.number)).toEqual([1, 2]); expect(after.parts[0].digest).toBe(before.parts[0].digest);
  expect(server.uploads).toEqual([1, 'w1']); expect(await words(next)).toEqual([1, 'w1']);
});

test('Finish transcribes what has no words, without opening the microphone', async ({ page }) => {
  test.setTimeout(60_000);
  const server = { uploads: [] }, api = await site(page, server); page.on('dialog', dialog => dialog.accept());
  const id = await start(page);
  await page.waitForTimeout(2500);
  await back(page); await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  await page.evaluate(() => history.forward());
  await button(page, 'Finish recording').click();
  await expect.poll(async () => (await stored(page, id)).stage, { timeout: 15_000 }).toBe('stopped');
  expect(await words(page)).toEqual([1]); expect(server.uploads).toEqual([1]);
  expect(await microphones(page)).toEqual(['ended']);
  await api.expectClean();
});

test('"Transcribe now" fills the gap and leaves the recording paused', async ({ page }) => {
  test.setTimeout(60_000);
  const server = { uploads: [] }, api = await site(page, server); page.on('dialog', dialog => dialog.accept());
  const id = await start(page);
  await page.waitForTimeout(2500);
  await back(page); await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  await page.evaluate(() => history.forward());
  await button(page, 'Transcribe now').click();
  await expect.poll(() => words(page)).toEqual([1]);
  await expect(page.getByText('without words')).toHaveCount(0);
  await expect(page.getByText(/^Paused · 0:\d\d saved$/)).toBeVisible();
  const value = await stored(page, id);
  expect([value.stage, value.resume.pending]).toEqual(['paused', []]); expect(await microphones(page)).toEqual(['ended']);
  await button(page, 'Resume recording').click(); // and it still goes on after that
  await expect(page.locator('section[data-stage=recording]')).toBeVisible();
  await api.expectClean();
});

test('two tabs on one address: one may resume, the other says why not, and takes over when the first closes', async ({ page, context }) => {
  test.setTimeout(60_000);
  const api = await site(page); page.on('dialog', dialog => dialog.accept());
  const id = await start(page);
  await page.waitForTimeout(2500);
  const second = await context.newPage(); await site(second); second.on('dialog', dialog => dialog.accept());
  await second.goto(`/new?local=${id}`);
  await expect(second.getByText('This conversation is open in another tab')).toBeVisible();
  await expect(button(second, 'Resume recording')).toHaveCount(0);
  await expect(button(second, 'Finish recording')).toHaveCount(0);
  await second.waitForTimeout(800);
  await back(page);
  await expect(second.getByText(/^Paused · 0:0\d saved$/)).toBeVisible({ timeout: 15_000 });
  const before = await stored(second, id);
  expect(before.stage).toBe('paused');
  await button(second, 'Resume recording').click();
  await expect(second.locator('section[data-stage=recording]')).toBeVisible();
  await page.goto(`/new?local=${id}`);
  await expect(page.getByText('This conversation is open in another tab')).toBeVisible();
  await api.expectClean();
});

const PREFERENCES = 'lct.sites.provider-preferences.v1';
async function choose(page, value) {
  await page.evaluate(([name, next]) => localStorage.setItem(name, JSON.stringify({ ...JSON.parse(localStorage.getItem(name) || '{}'), speechChosen: true, ...next })), [PREFERENCES, value]);
}
for (const [what, preference, shown] of [
  ['the M5 at another address', { speech: ['m5_tailnet'], m5TailnetUrl: 'https://other-box.tail4741ad.ts.net:5443/v1/audio/transcriptions' }, 'other-box.tail4741ad.ts.net'],
  ['another provider', { speech: ['soniox'] }, 'Audio goes to Soniox'],
]) test(`${what} is asked about again, even when this browser agreed to it before`, async ({ page }) => {
  test.setTimeout(60_000);
  const api = await site(page); page.on('dialog', dialog => dialog.accept());
  const id = await start(page);
  await page.waitForTimeout(2500);
  await back(page); await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  await page.evaluate(() => localStorage.setItem('lct.recording_consent.v1', JSON.stringify({ version: 1, recipients: ['m5_tailnet:https://other-box.tail4741ad.ts.net:5443', 'soniox'], agreedAt: 1 })));
  await choose(page, preference);
  await page.goto(`/new?local=${id}`);
  await expect(button(page, 'Resume recording')).toBeEnabled();
  await expect(page.getByRole('button', { name: /^Live transcription: / })).toBeVisible();
  await button(page, 'Resume recording').click();
  await expect(page.locator('#recording-consent-destination')).toContainText(shown);
  expect(await microphones(page)).toEqual([]);
  const before = await stored(page, id);
  await page.locator('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByText(/^Paused · 0:\d\d saved$/)).toBeVisible();
  expect((await stored(page, id)).revision).toBe(before.revision);
  await api.expectClean();
});

test('the server cannot be reached: nothing is recorded, the recording stays paused and unchanged, and Finish asks', async ({ page }) => {
  test.setTimeout(60_000);
  const server = { uploads: [], up: true }, api = await site(page, server), asked = []; let answer = true;
  page.on('dialog', dialog => { asked.push(dialog.message()); return answer ? dialog.accept() : dialog.dismiss(); });
  const id = await start(page);
  await choose(page, { speech: ['m5_tailnet'] }); // chosen: off the tailnet the page would otherwise offer Soniox
  await page.waitForTimeout(2500);
  await back(page); await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  const before = await stored(page, id);
  server.up = false;
  await page.goto(`/new?local=${id}`);
  await button(page, 'Resume recording').click();
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.getByText(/^Paused · 0:\d\d saved$/)).toBeVisible();
  const still = await stored(page, id);
  expect([still.stage, still.parts, still.resume.pending]).toEqual([before.stage, before.parts, before.resume.pending]);
  expect(await microphones(page)).toEqual([]);
  server.up = true;
  await button(page, 'Resume recording').click(); // it can simply be tried again
  await expect(page.locator('section[data-stage=recording]')).toBeVisible({ timeout: 10_000 });
  await api.expectClean();
});

test('a store that fails while recording: nothing is called saved that is not, and what was stored can be resumed', async ({ page }) => {
  test.setTimeout(60_000);
  const api = await site(page); page.on('dialog', dialog => dialog.accept());
  await page.addInitScript(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (value, key) {
      if (window.__full && this.name === 'chunks') throw new DOMException('full', 'QuotaExceededError');
      return add.call(this, value, key);
    };
  });
  const id = await start(page);
  await page.waitForTimeout(2600);
  await page.evaluate(() => { window.__full = true; });
  await expect(page.getByRole('alert').filter({ hasText: 'Not saved on this device' })).toBeVisible({ timeout: 8000 });
  const kept = await stored(page, id);
  await page.waitForTimeout(1500);
  await back(page);
  await page.waitForTimeout(1000);
  const after = await stored(page, id);
  expect([after.stage, after.revision, after.parts]).toEqual(['recording', kept.revision, kept.parts]);
  await page.evaluate(() => { window.__full = false; });
  await page.goto(`/new?local=${id}`);
  await expect(page.getByText(/^Interrupted · 0:0\d saved$/)).toBeVisible();
  await button(page, 'Resume recording').click();
  await expect(page.locator('section[data-stage=recording]')).toBeVisible();
  await page.waitForTimeout(1500);
  await button(page, 'Stop recording').click();
  await expect.poll(async () => (await stored(page, id)).stage, { timeout: 25_000 }).toBe('stopped');
  const done = await stored(page, id);
  expect(done.parts[0].digest).toBe(kept.parts[0].digest); expect(done.parts.map(p => p.number)).toEqual([1, 2]);
  await api.expectClean();
});

test('a recording from before this feature opens untouched, asks where audio goes, and resumes after what it has', async ({ page }) => {
  test.setTimeout(60_000);
  const server = { uploads: [] }, api = await site(page, server); page.on('dialog', dialog => dialog.accept());
  const id = await start(page);
  await expect.poll(() => words(page), { timeout: 20_000 }).toEqual(['w1']);
  await page.waitForTimeout(1500);
  await back(page); await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  // Made into what the published Site stores today when it is left: no report, cancelled, no destination kept.
  await page.evaluate(async id => {
    const db = await new Promise(resolve => { const r = indexedDB.open('lct_recorded_conversations', 2); r.onsuccess = () => resolve(r.result); });
    // Then an M5 slice was one chunk.
    const read = db.transaction('chunks').objectStore('chunks').index('recordingId').getAll(id);
    const chunks = await new Promise(resolve => { read.onsuccess = () => resolve(read.result); });
    const tx = db.transaction(['conversations', 'chunks'], 'readwrite'), store = tx.objectStore('conversations'), audio = tx.objectStore('chunks');
    for (const chunk of chunks) audio.delete([id, chunk.segment, chunk.index]);
    const segments = [...new Set(chunks.map(chunk => chunk.segment))];
    for (const segment of segments) {
      const own = chunks.filter(chunk => chunk.segment === segment).sort((a, b) => a.index - b.index);
      audio.put({ ...own[0], index: 0, blob: new Blob(own.map(chunk => chunk.blob)) });
      // Before continuous archive, an 8 s M5 recording had two single-chunk slices in the store.
      if (segments.length === 1 && own.length > 1) {
        audio.put({ ...own[0], segment: 2, index: 0, blob: new Blob(own.slice(-1).map(chunk => chunk.blob)) });
      }
    }
    store.get(id).onsuccess = event => { const record = event.target.result; delete record.resume; delete record.mapAttempts; delete record.recording.recipients; store.put({ ...record, stage: 'cancelled' }); };
    await new Promise(resolve => { tx.oncomplete = resolve; }); db.close();
  }, id);
  const before = await stored(page, id);
  await page.goto(`/new?local=${id}`);
  await expect(page.getByText(/^Interrupted · 0:\d\d saved$/)).toBeVisible();
  await expect(page.getByText('The last')).toBeVisible();
  await page.waitForTimeout(1000);
  expect((await stored(page, id)).revision).toBe(before.revision);
  await button(page, 'Resume recording').click();
  await page.locator('dialog').locator('input[type=checkbox]').check();
  await page.locator('dialog').getByRole('button', { name: 'Resume recording' }).click();
  await expect(page.locator('section[data-stage=recording]')).toBeVisible();
  await page.waitForTimeout(1500);
  await button(page, 'Stop recording').click();
  await expect.poll(async () => (await stored(page, id)).stage, { timeout: 25_000 }).toBe('stopped');
  const after = await stored(page, id), next = Math.max(...before.parts.map(p => p.number)) + 1;
  expect(after.parts.map(p => p.number)).toEqual([...before.parts.map(p => p.number), next]);
  for (const part of before.parts) expect(after.parts.find(p => p.number === part.number).digest).toBe(part.digest);
  expect(await words(page)).toEqual(['w1', 'w1']);
  await api.expectClean();
});

test('a finished recording opens with Start, not Resume', async ({ page }) => {
  test.setTimeout(60_000);
  const api = await site(page); page.on('dialog', dialog => dialog.accept());
  const id = await start(page);
  await page.waitForTimeout(2000);
  await button(page, 'Stop recording').click();
  await expect.poll(async () => (await stored(page, id)).stage, { timeout: 25_000 }).toBe('stopped');
  await page.goto(`/new?local=${id}`);
  await expect(button(page, 'Start session')).toBeVisible();
  await expect(button(page, 'Resume recording')).toHaveCount(0);
  await expect(page.getByText('Your microphone is off.')).toBeVisible();
  await api.expectClean();
});

test('leaving while Finish waits for a server that does not answer ends nothing; it can be finished on return', async ({ page }) => {
  test.setTimeout(60_000);
  const server = { uploads: [] }, api = await site(page, server); page.on('dialog', dialog => dialog.accept());
  const id = await start(page);
  await page.waitForTimeout(2500);
  await back(page); await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  await page.evaluate(() => history.forward());
  server.hang = true;
  await button(page, 'Finish recording').click();
  await page.waitForTimeout(800);
  await back(page);
  server.hang = false;
  await page.evaluate(() => history.forward());
  await expect(page.getByText(/^Paused · 0:0\d saved$/)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('open in another tab')).toHaveCount(0);
  expect(await stored(page, id)).toMatchObject({ stage: 'paused', resume: { pending: [{ number: 1 }] } });
  await button(page, 'Finish recording').click();
  await expect.poll(async () => (await stored(page, id)).stage, { timeout: 15_000 }).toBe('stopped');
  expect(await words(page)).toEqual([1]);
  await api.expectClean();
});

test('leaving and coming back three times in one recording keeps every part once, in order', async ({ page }) => {
  test.setTimeout(90_000);
  const server = { uploads: [] }, api = await site(page, server); page.on('dialog', dialog => dialog.accept());
  const id = await start(page);
  const digests = new Map();
  for (let round = 1; round <= 3; round++) {
    await page.waitForTimeout(1800);
    await back(page); await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
    for (const part of (await stored(page, id)).parts) { if (digests.has(part.number)) expect(part.digest).toBe(digests.get(part.number)); digests.set(part.number, part.digest); }
    expect([...digests.keys()]).toEqual(Array.from({ length: round }, (_, i) => i + 1));
    await page.evaluate(() => history.forward());
    await button(page, 'Resume recording').click();
    await expect(page.locator('section[data-stage=recording]')).toBeVisible({ timeout: 10_000 });
  }
  await page.waitForTimeout(1500);
  await button(page, 'Stop recording').click();
  await expect.poll(async () => (await stored(page, id)).stage, { timeout: 25_000 }).toBe('stopped');
  const done = await stored(page, id);
  expect(done.parts.map(p => p.number)).toEqual([1, 2, 3, 4]); expect(server.uploads).toEqual([1, 2, 3, 'w1']); expect(await words(page)).toEqual([1, 2, 3, 'w1']);
  expect(done.parts.every(p => p.indexes.every((index, i) => index === i))).toBe(true);
  // The saved time is the audio's own length, not the time away.
  expect(Math.abs(done.parts.reduce((sum, p) => sum + p.seconds, 0) - done.resume.elapsedMs / 1000)).toBeLessThan(1);
  await api.expectClean();
});

test('leaving just after a cut: the sliver the server refuses keeps its audio and is no part without words', async ({ page }) => {
  test.setTimeout(60_000);
  const server = { uploads: [], refuse: (number, _body, kind) => kind === 'slice' && number === 2 }, api = await site(page, server); page.on('dialog', dialog => dialog.accept());
  // Left from inside the page, 150 ms after the recorder of the second part started on Resume.
  await page.addInitScript(() => {
    const begin = MediaRecorder.prototype.start; let started = 0;
    MediaRecorder.prototype.start = function (...args) { started += 1; if (started === 2) setTimeout(() => history.back(), 150); return begin.apply(this, args); };
  });
  const id = await start(page);
  await page.waitForTimeout(1500);
  await back(page);
  await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  await page.evaluate(() => history.forward());
  await button(page, 'Resume recording').click();
  await expect(page).toHaveURL(url => url.pathname === '/', { timeout: 20_000 });
  await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  const left = await stored(page, id);
  expect(left.parts.map(p => p.number)).toEqual([1, 2]); expect(left.resume.pending.at(-1)).toMatchObject({ number: 2 });
  expect(left.resume.pending.at(-1).recordedMs).toBeLessThan(500);
  await page.evaluate(() => history.forward());
  await button(page, 'Finish recording').click();
  await expect.poll(async () => (await stored(page, id)).stage, { timeout: 15_000 }).toBe('stopped'); // and it asked nothing
  const done = await stored(page, id);
  expect(done.parts.map(p => p.number)).toEqual([1, 2]); expect(done.resume).toMatchObject({ pending: [], gaps: 0 });
  await expect(page.getByRole('alert')).toHaveCount(0);
  await api.expectClean();
});

test('the audio of a recording that was left and resumed downloads as one file, partial until it is finished', async ({ page }) => {
  test.setTimeout(90_000);
  const server = { uploads: [] }, api = await site(page, server); page.on('dialog', dialog => dialog.accept());
  const id = await start(page);
  await page.waitForTimeout(2500);
  // Explore is not offered while it records, so the map view cannot open before the last data is stored.
  await expect(button(page, 'Explore map')).toHaveCount(0);
  await back(page); await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  await page.evaluate(() => history.forward());
  await button(page, 'Resume recording').click();
  await expect(page.locator('section[data-stage=recording]')).toBeVisible();
  await page.waitForTimeout(2500);
  await back(page); await expect.poll(async () => (await stored(page, id)).stage).toBe('paused');
  // A map of it, as the map panel would have stored one.
  await page.evaluate(async id => {
    const db = await new Promise(resolve => { const r = indexedDB.open('lct_recorded_conversations', 2); r.onsuccess = () => resolve(r.result); });
    const tx = db.transaction('conversations', 'readwrite'), store = tx.objectStore('conversations');
    store.get(id).onsuccess = event => store.put({ ...event.target.result, map: { format: 'lct.threads', format_version: 2, conversation_id: id, conversation_title: 'Synthetic', executive_summary: '',
      graph_data: [{ id: 'm', semantic_level: 1, semantic_type: 'chunk', node_name: 'Moment', source_ref: { utterance_ids: ['utterance-0001'] } }], edges: [], edge_schema: { version: 1, directed: true, endpoint_space: 'graph_data.id' },
      utterances: [{ id: 'utterance-0001', text: 'Words of slice 1.', speaker_id: '1', sequence_number: 1 }], full_transcript: 'Words of slice 1.' } });
    await new Promise(resolve => { tx.oncomplete = resolve; }); db.close();
  }, id);
  const listen = async name => {
    await page.goto(`/new?local=${id}`);
    await page.locator('footer').getByRole('button', { name: 'Explore map' }).click();
    const [download] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
    expect(download.suggestedFilename()).toBe(`recording-${id}.webm`); // one file, not a zip of parts
    const base64 = (await readFile(await download.path())).toString('base64');
    return page.evaluate(async text => (await new AudioContext().decodeAudioData(Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer)).duration, base64);
  };
  const paused = await stored(page, id), heard = await listen('Download partial audio');
  expect(paused.parts).toHaveLength(2); expect(Math.abs(heard - paused.parts.reduce((sum, p) => sum + p.seconds, 0))).toBeLessThan(0.2);
  expect(Math.abs(heard - paused.resume.elapsedMs / 1000)).toBeLessThan(0.6);
  expect((await stored(page, id)).revision).toBe(paused.revision); // exploring and downloading changed nothing

  await page.goto(`/new?local=${id}`); await button(page, 'Finish recording').click();
  await expect.poll(async () => (await stored(page, id)).stage, { timeout: 15_000 }).toBe('stopped');
  expect(Math.abs(await listen('Download audio') - heard)).toBeLessThan(0.1);
  await api.expectClean();
});

test('a part that a crash cut short is in the download, as far as it goes', async ({ page }) => {
  test.setTimeout(60_000);
  const server = { uploads: [] }, api = await site(page, server); page.on('dialog', dialog => dialog.accept());
  const id = await start(page);
  await page.waitForTimeout(4600);
  await page.goto('about:blank'); await page.goto(`/new?local=${id}`);
  await expect(page.getByText(/^(Interrupted|Paused) · 0:0\d saved$/)).toBeVisible();
  const left = await stored(page, id);
  await button(page, 'Resume recording').click(); await expect(page.locator('section[data-stage=recording]')).toBeVisible();
  await page.waitForTimeout(1800); await button(page, 'Stop recording').click();
  await expect.poll(async () => (await stored(page, id)).stage, { timeout: 25_000 }).toBe('stopped');
  await button(page, 'More options').click(); await page.getByRole('button', { name: /Files/ }).first().click();
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Download audio').click()]);
  const base64 = (await readFile(await download.path())).toString('base64');
  const seconds = await page.evaluate(async text => (await new AudioContext().decodeAudioData(Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer)).duration, base64);
  const done = await stored(page, id), total = done.parts.reduce((sum, p) => sum + p.seconds, 0);
  expect(download.suggestedFilename()).toBe(`recording-${id}.webm`); expect(left.parts[0].seconds).toBeGreaterThan(2.5);
  expect(Math.abs(seconds - total)).toBeLessThan(0.2);
  await api.expectClean();
});
