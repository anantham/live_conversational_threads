// @vitest-environment jsdom
// Test intent: tests/intent/map-words-permission.md (the recording dialog). Stand-in recorder; synthetic keys.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ sessions: [] }));
vi.mock('../components/recording/ConversationServiceStatus.jsx', () => ({ default: () => null }));
vi.mock('../services/cloud/localConversationStore.js', () => ({ readLocalConversation: async () => null, saveLocalConversation: async () => {} }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => null }));
vi.mock('../services/cloud/recordingSession.js', () => ({ RecordingSession: class {
  constructor(callbacks) { this.callbacks = callbacks; fixture.sessions.push(this); }
  async start() { this.callbacks.onStage({ stage: 'recording', message: 'Recording.', startedAt: Date.now() }); }
  async stop() { this.callbacks.onStage({ stage: 'stopped', message: 'Recording complete.', startedAt: Date.now() }); }
  cancel() {}
} }));
import SitesNewConversation from './SitesNewConversation.jsx';
import { SitesRuntimeContext } from '../contexts/SitesRuntimeContext';
import { readMapConsent, rememberMapConsent } from '../services/cloud/mapConsent.js';
import { rememberRecordingConsent } from '../services/cloud/recordingConsent.js';

const own = (...backends) => ({ credentialsReady: true, keys: Object.fromEntries(backends.map(b => [b, 'synthetic'])),
  preferences: { speech: ['soniox'], map: backends, models: {}, guidance: '', mapChain: backends.map(backend => ({ backend, model: 'm' })) } });
const withSiteKey = { ...own('anthropic'), preferences: { ...own('anthropic').preferences, mapChain: [{ backend: 'anthropic', model: 'm' }, { backend: 'openrouter', model: '' }] } };
let host, root, soniox;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); fixture.sessions = [];
  soniox = { enabled: true, audience: 'public', max_session_seconds: 300 };
  HTMLDialogElement.prototype.showModal = function () { this.open = true; }; HTMLDialogElement.prototype.close = function () { this.open = false; };
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:fixture'; static revokeObjectURL = () => {}; });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } }); vi.stubGlobal('MediaRecorder', class {});
  vi.stubGlobal('fetch', vi.fn(async path => new Response(JSON.stringify(path.includes('soniox') ? soniox : { enabled: false, available: false, configured: false }), { status: 200 })));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); delete HTMLDialogElement.prototype.showModal; delete HTMLDialogElement.prototype.close; });
const show = async runtime => { await act(async () => root.render(<SitesRuntimeContext.Provider value={runtime}><MemoryRouter initialEntries={['/new']}><SitesNewConversation /></MemoryRouter></SitesRuntimeContext.Provider>)); await act(async () => { await new Promise(resolve => setTimeout(resolve)); }); };
const button = name => [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === name || b.textContent === name);
const click = name => act(async () => { button(name).click(); await Promise.resolve(); });
const boxes = () => [...host.querySelectorAll('dialog label')].map(label => label.textContent.slice(0, 20));
const tick = text => act(async () => [...host.querySelectorAll('dialog label')].find(label => label.textContent.startsWith(text)).querySelector('input').click());
const recording = 'I will only record p', maps = 'Make maps while I re';

it('asks, unticked, apart from the recording promise, and names who, how often and how many times', async () => {
  await show(own('anthropic', 'gemini')); await click('Start session');
  expect(boxes()).toEqual([recording, maps]);
  const label = [...host.querySelectorAll('dialog label')][1];
  expect(label.querySelector('input').checked).toBe(false);
  expect(label.textContent).toBe('Make maps while I record (optional). With your own key, the words so far go to Anthropic (Claude), Google Gemini through Google AI Studio, at most every 25 seconds and 20 times. This also counts for later recordings, meetings and audio imports. Without it no words are sent for maps.');
});
it('the tick is optional, and a tick for maps alone does not start a recording', async () => {
  await show(own('anthropic')); await click('Start session'); await tick('Make maps');
  expect(button('Start transcription').disabled).toBe(true);
});
it.each([[true], [false]])('remembers the answer %s, and Start does not ask again', async yes => {
  await show(own('anthropic')); await click('Start session'); await tick('I will'); if (yes) await tick('Make maps');
  await click('Start transcription');
  expect(readMapConsent(['anthropic'])).toBe(yes); expect(fixture.sessions).toHaveLength(1);
  await click('Stop recording'); await click('Start session');
  expect(host.querySelector('dialog')).toBeNull(); expect(fixture.sessions).toHaveLength(2);
});
it('Cancel answers nothing and records nothing', async () => {
  await show(own('anthropic')); await click('Start session'); await tick('I will'); await tick('Make maps'); await click('Cancel');
  expect(readMapConsent(['anthropic'])).toBeNull(); expect(fixture.sessions).toHaveLength(0);
});
it('when only this question is open, it asks only it', async () => {
  rememberRecordingConsent(['soniox']);
  await show(own('anthropic')); await click('Start session');
  expect(boxes()).toEqual([maps]); expect(fixture.sessions).toHaveLength(0);
  expect(document.activeElement).toBe(host.querySelector('dialog input'));
  await click('Start transcription'); expect(readMapConsent(['anthropic'])).toBe(false); expect(fixture.sessions).toHaveLength(1);
});
it('asks again when the recipients change', async () => {
  rememberRecordingConsent(['soniox']); rememberMapConsent(['anthropic'], true);
  await show(own('anthropic', 'gemini')); await click('Start session');
  expect(boxes()).toEqual([maps]);
});
it('remembers what was shown, not what the keys are by then', async () => {
  await show(own('anthropic')); await click('Start session'); await tick('I will'); await tick('Make maps');
  await show(own('anthropic', 'gemini')); await click('Start transcription');
  expect([readMapConsent(['anthropic']), readMapConsent(['anthropic', 'gemini'])]).toEqual([true, null]);
});
it('is not asked for an order with a Site key', async () => {
  await show(withSiteKey); await click('Start session');
  expect(boxes()).toEqual([recording]); await tick('I will'); await click('Start transcription'); expect(localStorage.getItem('lct.map_consent.v1')).toBeNull();
});
it('is not asked for audio only', async () => {
  soniox = { ...soniox, enabled: false };
  await show(own('anthropic')); await click('Start session');
  expect(boxes()).toEqual([recording]); await tick('I will'); await click('Start recording'); expect(localStorage.getItem('lct.map_consent.v1')).toBeNull();
});
it('does not say that nothing is uploaded', async () => {
  await show(own('anthropic')); await click('Start session');
  expect(host.querySelector('dialog').textContent).not.toContain('Nothing is uploaded');
  expect(host.querySelector('dialog details').textContent).toContain('Saving here uploads nothing; a cloud save or sharing is a separate choice, and so is sending words to make maps.');
});

// What was answered at Start binds the recording before its first words, which is when the panel that sends them appears.
const speak = () => act(async () => { fixture.sessions.at(-1).callbacks.onTranscript({ finalText: words, partialText: '', partialTokens: [], finalTokens: [{ text: words, speaker: 'S1', startMs: 0, endMs: 4000 }] }); await new Promise(resolve => setTimeout(resolve, 0)); });
const words = 'We talk about a synthetic garden, then about a reading group, and then about who would look after both of them through the summer months.';
const mapStatus = { available: true, personal: true, personal_available: true, audience: 'public', providers: { openrouter: { enabled: true, model: 'fixture/model', provider: 'Fixture', fallback_models: [] } } };
// In short steps: React applies what changed only when an act ends.
const wait = async ms => { for (let i = 0; i < ms / 50; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); }); };
const sent = () => fetch.mock.calls.filter(([path]) => path === '/api/cloud/map/generate').map(([, options]) => JSON.parse(options.body).routes.map(route => route.backend));
function providersAnswer() {
  const answer = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => (path === '/api/cloud/map/status' ? new Response(JSON.stringify(mapStatus), { status: 200, headers: { 'content-type': 'application/json' } }) : path === '/api/cloud/map/generate' ? new Promise(() => {}) : answer(path, options)));
}
async function startAnd(runtime, { yes }) {
  providersAnswer(); await show(runtime); await click('Start session');
  await tick('I will'); if (yes) await tick('Make maps');
  await click('Start transcription');
}
it('control: a yes at Start sends to its recipients', async () => {
  await startAnd(own('anthropic'), { yes: true }); await speak(); await wait(2000);
  expect(sent()).toEqual([['anthropic']]);
});
it.each([[true], [false]])('answered %s for one, an older yes to more: the order changes before the first words, and nothing is sent', async yes => {
  rememberMapConsent(['anthropic', 'gemini'], true);
  await startAnd(own('anthropic'), { yes }); await show(own('anthropic', 'gemini')); await speak(); await wait(2000);
  expect(sent()).toEqual([]);
});
it('a no at Start holds when another tab says yes before the first words', async () => {
  await startAnd(own('anthropic'), { yes: false }); rememberMapConsent(['anthropic'], true); await speak(); await wait(2000);
  expect(sent()).toEqual([]);
});
it('a yes at Start ends when another tab says no before the first words', async () => {
  await startAnd(own('anthropic'), { yes: true }); rememberMapConsent(['anthropic'], false); await speak(); await wait(2000);
  expect(sent()).toEqual([]);
});
it('the order changes while the dialog is open: the answer is for what it named', async () => {
  rememberMapConsent(['anthropic', 'gemini'], true);
  providersAnswer(); await show(own('anthropic')); await click('Start session'); await tick('I will'); await tick('Make maps');
  await show(own('anthropic', 'gemini')); await click('Start transcription'); await speak(); await wait(2000);
  expect(sent()).toEqual([]);
});
it('an order with a Site key at Start, own keys before the first words: an older yes does not count', async () => {
  rememberMapConsent(['anthropic'], true);
  await startAnd(withSiteKey, { yes: false }); await show(own('anthropic')); await speak(); await wait(2000);
  expect(sent()).toEqual([]);
});
it('a Site key at Start and the same recipients with own keys before the first words: an older yes does not count', async () => {
  rememberMapConsent(['anthropic', 'openrouter'], true);
  await startAnd(withSiteKey, { yes: false }); await show(own('anthropic', 'openrouter')); await speak(); await wait(2000);
  expect(sent()).toEqual([]);
});
it('the next recording is asked by its own order', async () => {
  await startAnd(own('anthropic'), { yes: false }); await speak();
  await click('Stop recording'); rememberMapConsent(['anthropic'], true); vi.stubGlobal('confirm', () => true);
  await click('Start session'); await speak(); await wait(2000);
  expect(sent()).toEqual([['anthropic']]);
});
