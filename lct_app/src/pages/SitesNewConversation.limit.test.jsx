// @vitest-environment jsdom
// Test intent: tests/intent/recording-says-its-limit.md. The real page with a stand-in recorder; synthetic audio.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => { vi.stubEnv('VITE_STT_EDGE_URL', 'https://m5.example.ts.net/v1/audio/transcriptions'); });
const fixture = vi.hoisted(() => ({ session: null, options: null, left: 300000, voice: null, refuse: null }));
vi.mock('../components/recording/ConversationServiceStatus.jsx', async () => {
  const { useEffect } = await import('react');
  return { default: function Stub({ onVoiceState }) { useEffect(() => { if (fixture.voice) onVoiceState?.(fixture.voice); }, [onVoiceState]); return null; } };
});
vi.mock('../services/cloud/localConversationStore.js', () => ({ readLocalConversation: async () => null, saveLocalConversation: async () => {} }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => null }));
vi.mock('../services/cloud/recordingSession.js', () => ({ RecordingSession: class {
  constructor(callbacks) { this.callbacks = callbacks; fixture.session = this; }
  async start(options) { fixture.options = options; this.callbacks.onStage({ stage: 'recording', message: 'Recording.', startedAt: Date.now() }); }
  remainingMs() { return fixture.left; }
  async stop() { this.callbacks.onStage({ stage: 'stopped', message: 'Recording complete.', startedAt: Date.now() }); }
  cancel() {}
} }));
vi.mock('../services/cloud/m5TailnetLiveSession.js', () => ({ M5TailnetLiveSession: class {
  constructor(callbacks) { this.callbacks = callbacks; }
  async start() { if (fixture.refuse) throw fixture.refuse; this.callbacks.onStage({ stage: 'recording', message: 'Recording.', startedAt: Date.now() }); }
  async stop() {} cancel() {}
} }));
import SitesNewConversation from './SitesNewConversation.jsx';
import { SitesRuntimeContext } from '../contexts/SitesRuntimeContext';

let host, root, soniox;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); Object.assign(fixture, { left: 300000, voice: null, refuse: null, options: null });
  soniox = { enabled: false, audience: 'public', max_session_seconds: 300 };
  HTMLDialogElement.prototype.showModal = function () { this.open = true; }; HTMLDialogElement.prototype.close = function () { this.open = false; };
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } }); vi.stubGlobal('MediaRecorder', class {});
  vi.stubGlobal('fetch', vi.fn(async path => new Response(JSON.stringify(path.includes('soniox') ? soniox : { enabled: false, available: false, configured: false }), { status: 200 })));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); delete HTMLDialogElement.prototype.showModal; delete HTMLDialogElement.prototype.close; });
async function mount(speech, keys = {}) {
  const page = <MemoryRouter initialEntries={['/new']}><SitesNewConversation /></MemoryRouter>;
  const runtime = { preferences: { speech, map: ['openrouter'], mapChain: [], guidance: '' }, keys, credentialsReady: true };
  await act(async () => root.render(speech ? <SitesRuntimeContext.Provider value={runtime}>{page}</SitesRuntimeContext.Provider> : page));
  await act(async () => { await new Promise(resolve => setTimeout(resolve)); });
}
const button = name => [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === name || b.textContent === name);
const click = name => act(async () => { button(name).click(); await Promise.resolve(); });
const stage = value => act(async () => fixture.session.callbacks.onStage({ startedAt: Date.now(), ...value }));
const timeLeft = () => [...host.querySelectorAll('footer p')].map(p => p.textContent).find(text => text.includes('left'));
async function record() {
  await click('Start session');
  const said = host.querySelector('#recording-consent-limit')?.textContent ?? null;
  await act(async () => host.querySelector('dialog input').click());
  await click(button('Start transcription') ? 'Start transcription' : 'Start recording');
  return said;
}

it('audio only: the limit is said before, the time left during, and the end after', async () => {
  await mount();
  expect(host.textContent).toContain('It stops by itself after 5 minutes at most.');
  expect(await record()).toBe('The recording stops by itself after at most 5 minutes or 2 MiB of audio.');
  expect(fixture.options.maxSessionSeconds).toBe(300); // the number that was said
  expect(timeLeft()).toBe('5:00 left');
  fixture.left = 42000; await stage({ stage: 'recording', message: 'Recording.' });
  expect(timeLeft()).toBe('0:42 left, then recording stops');
  await stage({ stage: 'paused', message: 'Paused.' }); expect(timeLeft()).toBe('0:42 left, then recording stops');
  await stage({ stage: 'stopped', limit: 'time', message: 'Recording stopped at its time limit. Nothing after that was recorded.' });
  expect(timeLeft()).toBeUndefined();
  // In the footer, which neither a full-screen transcript nor the tools cover; said once to a screen reader.
  const end = [...host.querySelectorAll('footer p')].find(node => node.textContent.includes('Nothing after that was recorded.'));
  expect(end.className).toContain('amber'); expect(end.getAttribute('role')).toBeNull();
  expect([...host.querySelectorAll('[role=status]')].find(node => node.textContent.includes('Nothing after')).className).toBe('sr-only');
  expect(host.textContent).not.toContain('Recording complete.');
});
it('a stop by a person says complete, quietly', async () => {
  await mount(); await record(); await click('Stop recording');
  const end = [...host.querySelectorAll('[role=status]')].find(node => node.textContent === 'Recording complete.');
  expect(end.className).not.toContain('amber');
});
it('Soniox: the Site\'s own limit is said', async () => {
  soniox = { ...soniox, enabled: true, max_session_seconds: 630 };
  await mount(['soniox']);
  expect(await record()).toBe('The recording stops by itself after at most 10 minutes 30 seconds, pauses not counted, or 2 MiB of audio.');
  expect(timeLeft()).toBe('5:00 left');
});
it('the M5 has no limit, and none is shown', async () => {
  await mount(['m5_tailnet']);
  expect(await record()).toBeNull(); expect(timeLeft()).toBeUndefined();
});
it('Soniox taking over from the M5 brings its limit, and says so', async () => {
  soniox = { ...soniox, enabled: true };
  fixture.refuse = Object.assign(new Error('M5 Tailnet cannot be reached.'), { canTryNext: true });
  await mount(['m5_tailnet', 'soniox']);
  expect(await record()).toBe('With Soniox the recording stops by itself after at most 5 minutes.');
  expect(host.textContent).toContain('Using Soniox instead. It stops by itself after 5 minutes at most.');
  expect(timeLeft()).toBe('5:00 left');
});
it.each([['limited', 'It has reached its shared limit.'], ['paused', 'Shared transcription is paused on this Site.']])('when the page switches to audio only by itself (%s), it says how long that lasts', async (voice, why) => {
  fixture.voice = voice; soniox = { ...soniox, enabled: true };
  await mount(['soniox']);
  expect(host.textContent).toContain(`${why} You can still record audio. Audio only stops by itself after 5 minutes at most.`);
});
it('a stop that Soniox\'s trouble ended says the limit in the footer too', async () => {
  soniox = { ...soniox, enabled: true }; await mount(['soniox']); await record();
  await stage({ stage: 'error', limit: 'time', message: 'Recording stopped at its time limit. And more.' });
  expect(host.querySelector('footer').textContent).toContain('Recording stopped at its time limit. And more.');
});
it('Soniox with a personal key advertises the personal 60-minute limit and 24 MiB bound', async () => {
  soniox = { ...soniox, enabled: false, personal_enabled: true, max_session_seconds: 300, personal_max_session_seconds: 3600 };
  await mount(['soniox'], { soniox: 'snx_personal_valid_key_1234567890' });
  expect(await record()).toBe('The recording stops by itself after at most 60 minutes, pauses not counted, or 24 MiB of audio.');
  expect(fixture.options).toMatchObject({ transcribe: true, maxSessionSeconds: 3600 });
});
