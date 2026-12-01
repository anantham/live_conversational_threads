// Test intent: tests/intent/map-words-permission.md. The built Site, a fake microphone, a stand-in for Soniox that hears
// one synthetic sentence, and a synthetic personal key saved as the Settings page saves one. No provider is reached.
import { test, expect } from '@playwright/test';
import { mockSiteApi } from './siteApi.js';

test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }, permissions: ['microphone'] });
const words = 'We talk about a synthetic garden, then about a reading group, and then about who would look after both of them through the summer months.';

async function ownKeys(page, ids) {
  await page.evaluate(async list => {
    const encode = new TextEncoder(), db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('lct.sites.provider-credentials', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('providers', { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
    });
    for (const id of list) {
      const wrappingKey = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']), iv = crypto.getRandomValues(new Uint8Array(12));
      const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encode.encode(id) }, wrappingKey, encode.encode('synthetic-personal-key-000000'));
      await new Promise(done => { const tx = db.transaction('providers', 'readwrite'); tx.objectStore('providers').put({ id, revision: crypto.randomUUID(), wrappingKey, iv, ciphertext, models: [], modelsFetchedAt: Date.now() }); tx.oncomplete = done; });
    }
    db.close();
    localStorage.setItem('lct.sites.provider-preferences.v1', JSON.stringify({ speech: ['soniox'], mapChain: list.map(backend => ({ backend, model: 'synthetic-model' })) }));
  }, ids);
}
async function open(page, ids = ['anthropic']) {
  const site = await mockSiteApi(page, {
    '/api/cloud/map/status': { body: { available: true, personal_available: true, attempt_limit_reached: false, personal: true, audience: 'public', providers: { openrouter: { enabled: true, model: 'synthetic/model', provider: 'synthetic', fallback_models: [] } } } },
    '/api/cloud/health/anthropic': { body: { service: 'anthropic', enabled: false, available: false, reachable: false, allowance: 'unknown', detail: 'Off.' }, stamp: true },
    '/api/cloud/soniox/session': { method: 'POST', body: { api_key: 'synthetic', expires_at: new Date(Date.now() + 600_000).toISOString(), session_id: 'synthetic', max_session_seconds: 300 } },
  });
  await page.routeWebSocket('wss://stt-rt.soniox.com/**', socket => socket.onMessage(message => {
    if (message === '') socket.send(JSON.stringify({ tokens: [], finished: true }));
    else if (typeof message === 'string') socket.send(JSON.stringify({ tokens: [{ text: words, start_ms: 0, end_ms: 4000, is_final: true, speaker: '1' }] }));
  }));
  const sent = [];
  await page.route('**/api/cloud/map/generate', route => { sent.push(route.request().postDataJSON()); return route.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"synthetic refusal"}' }); });
  await page.goto('/privacy'); await ownKeys(page, ids);
  await page.goto('/new'); await expect(page.getByRole('button', { name: 'Start session' })).toBeEnabled();
  return { site, sent };
}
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
