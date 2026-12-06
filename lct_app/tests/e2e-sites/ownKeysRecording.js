// A recording on the built Site with the visitor's own map keys: a fake microphone, a stand-in for Soniox that hears one
// synthetic sentence, and a synthetic personal key saved as the Settings page saves one. No provider is reached.
import { expect } from '@playwright/test';
import { mockSiteApi } from './siteApi.js';

export const fakeMicrophone = { launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] }, permissions: ['microphone'] };
export const words = 'We talk about a synthetic garden, then about a reading group, and then about who would look after both of them through the summer months.';

export async function ownKeys(page, ids) {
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
export async function openWithOwnKeys(page, ids = ['anthropic'], { quiet = false } = {}) {
  const site = await mockSiteApi(page, {
    '/api/cloud/map/status': { body: { available: true, personal_available: true, attempt_limit_reached: false, personal: true, audience: 'public', providers: { openrouter: { enabled: true, model: 'synthetic/model', provider: 'synthetic', fallback_models: [] } } } },
    '/api/cloud/health/anthropic': { body: { service: 'anthropic', enabled: false, available: false, reachable: false, allowance: 'unknown', detail: 'Off.' }, stamp: true },
    '/api/cloud/soniox/session': { method: 'POST', body: { api_key: 'synthetic', expires_at: new Date(Date.now() + 600_000).toISOString(), session_id: 'synthetic', max_session_seconds: 300 } },
  });
  let say; // speaks the sentence, for a test that starts quiet
  await page.routeWebSocket('wss://stt-rt.soniox.com/**', socket => socket.onMessage(message => {
    say = () => socket.send(JSON.stringify({ tokens: [{ text: words, start_ms: 0, end_ms: 4000, is_final: true, speaker: '1' }] }));
    if (message === '') socket.send(JSON.stringify({ tokens: [], finished: true }));
    else if (typeof message === 'string' && !quiet) say();
  }));
  const sent = [];
  await page.route('**/api/cloud/map/generate', route => { sent.push(route.request().postDataJSON()); return route.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"synthetic refusal"}' }); });
  await page.goto('/privacy'); await ownKeys(page, ids);
  await page.goto('/new'); await expect(page.getByRole('button', { name: 'Start session' })).toBeEnabled();
  return { site, sent, say: () => say() };
}
