// Test intent: tests/intent/sites-tailnet-default.md. The real provider and pages; only the question to the
// tailnet, the two recording sessions, key storage and the network are stand-ins. Synthetic data only.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions'); });
const { fixture, session } = vi.hoisted(() => {
  const fixture = { reach: null, asked: [], reachable: false, hold: false, m5: [], soniox: [], m5Fails: false, keys: {} };
  const session = list => class {
    constructor(options) { this.options = options; list.push(this); }
    async start() {
      if (list === fixture.m5 && fixture.m5Fails) throw Object.assign(new Error('M5 Tailnet STT could not be reached.'), { canTryNext: true });
      this.options.onStage({ stage: 'recording', message: 'Recording.', startedAt: Date.now() });
    }
    async stop() { this.options.onStage({ stage: 'stopped', message: 'Done.', startedAt: Date.now() }); }
    cancel() {}
  };
  return { fixture, session };
});
vi.mock('../services/cloud/tailnetReach.js', async importOriginal => { const real = await importOriginal();
  return { ...real, tailnetHealthUrl: address => (fixture.noServer ? null : real.tailnetHealthUrl(address)), get tailnetReach() { return fixture.reach; } }; });
vi.mock('../services/cloud/sitesProviderCredentialStore', () => ({
  readSavedProviderCredentials: async () => ({ entries: fixture.keys, unreadable: false }),
  writeSavedProviderKey: async () => {}, deleteSavedProviderKey: async () => {}, writeSavedProviderModels: async () => true,
}));
vi.mock('../services/cloud/localConversationStore.js', () => ({ readLocalConversation: async () => null, readCachedAudioTranscript: async () => null, saveLocalConversation: async () => {} }));
vi.mock('../components/recording/ConversationServiceStatus.jsx', () => ({ default: ({ voiceService }) => <div aria-label="Service status" data-voice-service={voiceService} /> }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => <div /> }));
vi.mock('../services/cloud/m5TailnetLiveSession.js', () => ({ M5TailnetLiveSession: session(fixture.m5) }));
vi.mock('../services/cloud/cloudConversationSession.js', () => ({ CloudConversationSession: session(fixture.soniox) }));
import SitesRuntimeProvider from '../contexts/SitesRuntimeProvider';
import SitesProviderSettings from '../components/settings/SitesProviderSettings';
import SitesAudioImport from './SitesAudioImport.jsx';
import SitesNewConversation from './SitesNewConversation.jsx';
import { SitesRuntimeContext } from '../contexts/SitesRuntimeContext';
import { createTailnetReach } from '../services/cloud/tailnetReach.js';
import { PROVIDER_PREFERENCES_KEY } from '../services/cloud/sitesProviderPreferences.js';

const HOST = 'adityas-macbook-pro.tail4741ad.ts.net:5443';
const TO_BOTH = `Audio goes to your M5 Tailnet speech server at ${HOST} for live transcription, or to Soniox if that server cannot be reached.`;
const TO_SONIOX = 'Audio goes to Soniox for live transcription.';
const LEGACY = { speech: ['soniox'], map: ['anthropic'], mapChain: [{ backend: 'anthropic', model: 'claude-test' }], models: { anthropic: 'claude-test' }, openrouterProvider: '', m5TailnetUrl: '', guidance: '' };
const CONSENT = 'lct.recording_consent.v1';
let root, container, sonioxOpen, clock;
const saved = () => JSON.parse(localStorage.getItem(PROVIDER_PREFERENCES_KEY));
const save = value => localStorage.setItem(PROVIDER_PREFERENCES_KEY, JSON.stringify(value));
const agree = (...recipients) => localStorage.setItem(CONSENT, JSON.stringify({ version: 1, recipients, agreedAt: 1 }));
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); sonioxOpen = true; clock = 1_000_000;
  Object.assign(fixture, { noServer: false, reachable: false, hold: false, m5Fails: false, keys: {} });
  fixture.asked.length = fixture.m5.length = fixture.soniox.length = 0;
  const ask = url => new Promise(answer => { const entry = { url, answer }; fixture.asked.push(entry); if (!fixture.hold) answer(fixture.reachable); });
  fixture.reach = createTailnetReach({ ask, permission: async () => fixture.permission || null, now: () => clock });
  fixture.permission = null;
  for (const name of ['showModal', 'close']) HTMLDialogElement.prototype[name] = function () { this.open = name === 'showModal'; };
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:synthetic'; static revokeObjectURL() {} });
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } }); vi.stubGlobal('MediaRecorder', class {});
  vi.stubGlobal('fetch', vi.fn(async path => new Response(JSON.stringify(String(path).includes('soniox')
    ? { enabled: sonioxOpen, max_session_seconds: 300 } : { enabled: false, configured: false, synthetic_only: true }), { status: 200 })));
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove();
  delete HTMLDialogElement.prototype.showModal; delete HTMLDialogElement.prototype.close;
  vi.unstubAllGlobals(); vi.useRealTimers();
});
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 5)); });
async function open(Page) {
  await act(async () => root.render(<SitesRuntimeProvider><MemoryRouter><Page /></MemoryRouter></SitesRuntimeProvider>));
  await settle();
}
const button = name => [...container.querySelectorAll('button')].find(element => (element.getAttribute('aria-label') || element.textContent) === name);
const press = async name => { await act(async () => button(name).click()); await settle(); };
const dialog = () => container.querySelector('dialog');
const says = () => container.querySelector('#recording-consent-destination')?.textContent;
const confirm = async () => { await act(async () => dialog().querySelector('input[type=checkbox]').click()); await press('Start transcription'); };
const shown = () => container.querySelector('[aria-label="Service status"]').dataset.voiceService;
const turnTailscale = on => { fixture.reachable = on; clock += 60_000; };

describe('recording', () => {
  it.each([['a fresh browser', null], ['a browser with the order older builds saved for everyone', LEGACY]])('uses the M5 first in %s on the tailnet', async (_, stored) => {
    if (stored) save(stored);
    fixture.reachable = true; await open(SitesNewConversation);
    expect(shown()).toBe('m5_tailnet');
    await press('Start session');
    expect(says()).toBe(TO_BOTH);
    await confirm();
    expect(fixture.m5).toHaveLength(1); expect(fixture.soniox).toHaveLength(0);
    if (stored) expect(saved().speech).toEqual(['soniox']); else expect(saved()).toBeNull();
  });

  it.each([['a fresh browser', null], ['a browser with the order older builds saved for everyone', LEGACY]])('is Soniox with no mention of the M5 in %s off the tailnet', async (_, stored) => {
    if (stored) save(stored);
    await open(SitesNewConversation);
    expect(shown()).toBe('soniox');
    await press('Start session');
    expect(says()).toBe(TO_SONIOX);
    expect(container.textContent).not.toMatch(/M5|tailnet/i);
    await confirm();
    expect(fixture.soniox).toHaveLength(1); expect(fixture.m5).toHaveLength(0);
    // The page itself never contacts the tailnet here; only the Worker's question does.
    expect(fetch.mock.calls.map(([path]) => String(path)).filter(path => path.includes('.ts.net'))).toEqual([]);
  });

  it('uses the M5 first for an older order with Soniox first, and leaves that order as it was saved', async () => {
    save({ ...LEGACY, speech: ['soniox', 'm5_tailnet'] }); fixture.reachable = true;
    await open(SitesNewConversation);
    await press('Start session');
    expect(says()).toBe(TO_BOTH);
    expect(saved().speech).toEqual(['soniox', 'm5_tailnet']);
  });

  it('keeps an order with Soniox first that was chosen since, and asks the tailnet nothing', async () => {
    save({ ...LEGACY, speech: ['soniox', 'm5_tailnet'], speechChosen: true }); fixture.reachable = true;
    await open(SitesNewConversation);
    await press('Start session');
    expect(says()).toBe(TO_SONIOX);
    expect(fixture.asked).toEqual([]);
  });

  it('keeps an order the person chose, and asks the tailnet nothing', async () => {
    save({ ...LEGACY, speechChosen: true }); fixture.reachable = true;
    await open(SitesNewConversation);
    await press('Start session');
    expect(says()).toBe(TO_SONIOX);
    expect(fixture.asked).toEqual([]);
  });

  it('uses the M5 after Tailscale is turned on, without a reload, when Start is pressed', async () => {
    await open(SitesNewConversation);
    turnTailscale(true);
    await press('Start session');
    expect(says()).toBe(TO_BOTH);
    expect(shown()).toBe('m5_tailnet');
  });

  it('uses the M5 after Tailscale is turned on when the window is returned to', async () => {
    await open(SitesNewConversation);
    turnTailscale(true);
    await act(async () => window.dispatchEvent(new Event('focus'))); await settle();
    expect(shown()).toBe('m5_tailnet');
  });

  it('returns to Soniox alone when the tailnet is left', async () => {
    fixture.reachable = true; await open(SitesNewConversation);
    turnTailscale(false);
    await press('Start session');
    expect(says()).toBe(TO_SONIOX);
  });

  it('does not make Start wait on a question that is not answered', async () => {
    await open(SitesNewConversation);
    clock += 60_000; fixture.hold = true;
    await act(async () => button('Start session').click());
    expect(dialog()).toBeNull();
    await act(async () => new Promise(resolve => setTimeout(resolve, 700)));
    expect(says()).toBe(TO_SONIOX);
  });

  it('starts one recording for two quick presses while it asks', async () => {
    agree('soniox'); await open(SitesNewConversation);
    clock += 60_000; fixture.hold = true;
    await act(async () => { button('Start session').click(); button('Start session').click(); });
    await act(async () => { fixture.asked.at(-1).answer(false); }); await settle();
    expect(fixture.soniox).toHaveLength(1);
  });

  it('keeps the dialog on what it named when a second press was still waiting for an answer', async () => {
    await open(SitesNewConversation);
    clock += 60_000; fixture.hold = true;
    const wait = ms => act(async () => new Promise(resolve => setTimeout(resolve, ms)));
    await act(async () => button('Start session').click());
    await wait(300);
    await act(async () => button('Start session').click());
    await wait(330);
    expect(says()).toBe(TO_SONIOX); // the first press stopped waiting
    await act(async () => { fixture.asked.at(-1).answer(true); }); await wait(320);
    expect(says()).toBe(TO_SONIOX);
    await confirm();
    expect(fixture.m5).toHaveLength(0); expect(fixture.soniox).toHaveLength(1);
  });

  it('does not apply an answer about one server to another address saved in a different tab', async () => {
    save(LEGACY); fixture.reachable = true; await open(SitesNewConversation);
    expect(shown()).toBe('m5_tailnet');
    // This tab is behind the one that saved the address, so it has not asked the new server anything yet.
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    save({ ...LEGACY, m5TailnetUrl: 'https://other.tail4741ad.ts.net:5443/v1/audio/transcriptions' });
    await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: PROVIDER_PREFERENCES_KEY, storageArea: localStorage }))); await settle();
    expect(shown()).toBe('soniox');
    hidden.mockRestore();
  });

  it('does not let an agreement to Soniox stand for the M5', async () => {
    agree('soniox'); fixture.reachable = true; await open(SitesNewConversation);
    await press('Start session');
    expect(says()).toBe(TO_BOTH);
    expect(fixture.m5).toHaveLength(0); expect(fixture.soniox).toHaveLength(0);
  });

  it('does not let an agreement to the M5 with a Soniox fallback stand for Soniox alone', async () => {
    agree(`m5_tailnet:https://${HOST}`, 'soniox:fallback'); await open(SitesNewConversation);
    await press('Start session');
    expect(says()).toBe(TO_SONIOX);
    expect(fixture.soniox).toHaveLength(0);
  });

  it('sends nothing to the M5 when the dialog named Soniox and the M5 answers before Start is confirmed', async () => {
    await open(SitesNewConversation);
    await press('Start session');
    turnTailscale(true);
    await act(async () => window.dispatchEvent(new Event('online'))); await settle();
    expect(says()).toBe(TO_SONIOX);
    await confirm();
    expect(fixture.m5).toHaveLength(0); expect(fixture.soniox).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(CONSENT)).recipients).toEqual(['soniox']);
  });

  it('tries only what the dialog named when the M5 stops answering before Start is confirmed', async () => {
    sonioxOpen = false; fixture.reachable = true; await open(SitesNewConversation);
    await press('Start session');
    expect(says()).toBe(`Audio goes to your M5 Tailnet speech server at ${HOST} for live transcription.`);
    sonioxOpen = true; await press('Check connections');
    fixture.m5Fails = true; turnTailscale(false);
    await act(async () => window.dispatchEvent(new Event('online'))); await settle();
    await confirm();
    expect(fixture.m5).toHaveLength(1); expect(fixture.soniox).toHaveLength(0);
  });

  it('falls back to the Soniox the dialog named when the M5 fails its own check', async () => {
    fixture.reachable = true; fixture.m5Fails = true; await open(SitesNewConversation);
    await press('Start session'); await confirm();
    expect(fixture.m5).toHaveLength(1); expect(fixture.soniox).toHaveLength(1);
    expect(container.textContent).toContain('Using Soniox instead.');
  });

  it('records through the M5 on the tailnet while Soniox is closed', async () => {
    sonioxOpen = false; fixture.reachable = true; await open(SitesNewConversation);
    await press('Start session');
    expect(says()).toBe(`Audio goes to your M5 Tailnet speech server at ${HOST} for live transcription.`);
  });
});

// 2026-11-30 review: Start decided what it was for before it had the answer.
describe('Start while Soniox is closed', () => {
  const toggle = () => container.querySelector('input[role=switch]');
  beforeEach(() => { sonioxOpen = false; });

  it('asks, and transcribes through the M5, when Tailscale was turned on after the page opened', async () => {
    agree('soniox'); await open(SitesNewConversation);
    turnTailscale(true);
    await press('Start session');
    expect(says()).toBe(`Audio goes to your M5 Tailnet speech server at ${HOST} for live transcription.`);
    expect(fixture.soniox).toHaveLength(0);
  });

  it('still transcribes after an audio-only dialog was cancelled and the M5 answered', async () => {
    await open(SitesNewConversation);
    await press('Start session');
    expect(says()).toContain('Audio stays in this browser');
    await press('Cancel');
    turnTailscale(true);
    await act(async () => window.dispatchEvent(new Event('focus'))); await settle();
    expect(toggle().checked).toBe(true);
    await press('Start session');
    expect(says()).toContain('your M5 Tailnet speech server');
  });

  it('does not ask, and records audio only, when the person chose audio only', async () => {
    fixture.reachable = true; await open(SitesNewConversation);
    await act(async () => toggle().click());
    turnTailscale(true); const asked = fixture.asked.length;
    await press('Start session');
    expect(says()).toContain('Audio stays in this browser');
    expect(fixture.asked).toHaveLength(asked);
  });

  it('keeps wanting a transcript, and can ask again, when both close after a recording', async () => {
    sonioxOpen = true; agree('soniox'); await open(SitesNewConversation);
    await press('Start session'); await press('Stop recording');
    sonioxOpen = false; await press('Check connections');
    expect(toggle().checked).toBe(true);
    expect(button('Start session').disabled).toBe(true);
    turnTailscale(true); await press('Check connections');
    expect(button('Start session').disabled).toBe(false);
  });
});

describe('while Start waits for its answer', () => {
  const held = async () => { agree('soniox'); await open(SitesNewConversation); clock += 60_000; fixture.hold = true; await act(async () => button('Start session').click()); };
  const toggle = () => container.querySelector('input[role=switch]');

  it('cannot be changed from under it', async () => {
    await held();
    expect(toggle().disabled).toBe(true);
    await act(async () => { fixture.asked.at(-1).answer(false); }); await settle();
    expect(fixture.soniox).toHaveLength(1);
  });

  it('starts nothing once the page has been left', async () => {
    await held();
    await act(async () => root.render(<div />));
    await act(async () => { fixture.asked.at(-1).answer(false); }); await settle();
    expect(fixture.soniox).toHaveLength(0);
    expect(fixture.m5).toHaveLength(0);
  });

  it('can be pressed again for the next recording', async () => {
    await held();
    await act(async () => { fixture.asked.at(-1).answer(false); }); await settle();
    fixture.hold = false;
    await press('Stop recording');
    await press('Start session');
    expect(fixture.soniox).toHaveLength(2);
  });
});

it('leaves a running M5 recording alone when the server stops answering the question', async () => {
  fixture.reachable = true; await open(SitesNewConversation);
  await press('Start session'); await confirm();
  turnTailscale(false);
  await act(async () => window.dispatchEvent(new Event('online'))); await settle();
  expect(shown()).toBe('m5_tailnet');
  expect(fixture.m5).toHaveLength(1); expect(fixture.soniox).toHaveLength(0);
});

describe('file import', () => {
  const order = () => [...container.querySelectorAll('p')].map(node => node.textContent).find(text => text.startsWith('Transcription '));
  const agreement = () => container.querySelector('form label:has(input[type=checkbox])').textContent;
  it('puts the M5 first on the tailnet and names it in the agreement', async () => {
    save(LEGACY); fixture.reachable = true; await open(SitesAudioImport);
    expect(order()).toBe('Transcription M5 Tailnet STT → Soniox');
    expect(agreement()).toContain('send this audio to my M5 Tailnet speech server, Soniox for transcription');
  });
  it('puts the M5 before an older order and keeps its other engines', async () => {
    fixture.keys = { openai: { key: 'synthetic', revision: '1', models: [], modelsFetchedAt: 0 } };
    save({ ...LEGACY, speech: ['soniox', 'openai'] }); fixture.reachable = true; await open(SitesAudioImport);
    expect(order()).toBe('Transcription M5 Tailnet STT → Soniox → OpenAI');
  });
  it('leaves an older order as saved off the tailnet', async () => {
    fixture.keys = { openai: { key: 'synthetic', revision: '1', models: [], modelsFetchedAt: 0 } };
    save({ ...LEGACY, speech: ['soniox', 'openai'] }); await open(SitesAudioImport);
    expect(order()).toBe('Transcription Soniox → OpenAI');
  });
  it('is Soniox alone off the tailnet', async () => {
    save(LEGACY); await open(SitesAudioImport);
    expect(order()).toBe('Transcription Soniox');
    expect(container.textContent).not.toMatch(/M5|tailnet/i);
  });
  it('drops an agreement given before the order changed', async () => {
    await open(SitesAudioImport);
    const box = () => container.querySelector('form input[type=checkbox]');
    await act(async () => box().click());
    expect(box().checked).toBe(true);
    turnTailscale(true);
    await act(async () => window.dispatchEvent(new Event('focus'))); await settle();
    expect(agreement()).toContain('my M5 Tailnet speech server');
    expect(box().checked).toBe(false);
  });
});

it('keeps a permission on the import page when an answer changes nothing it named', async () => {
  fixture.hold = true; await open(SitesAudioImport);
  const box = () => container.querySelector('form input[type=checkbox]');
  await act(async () => box().click());
  await act(async () => { fixture.asked[0].answer(false); }); await settle();
  expect(box().checked).toBe(true);
});

it('does not say a file was not sent while it is being transcribed, when the order changes mid-run', async () => {
  fetch.mockImplementation(async path => { if (String(path).includes('soniox')) throw new TypeError('offline'); return new Response('{}', { status: 200 }); });
  fixture.reachable = true; await open(SitesAudioImport);
  await act(async () => {
    const input = container.querySelector('#audio-import-file');
    Object.defineProperty(input, 'files', { configurable: true, value: [new File(['synthetic'], 'garden.mp3')] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await act(async () => container.querySelector('form input[type=checkbox]').click());
  await act(async () => container.querySelector('button[type=submit]').click());
  turnTailscale(false);
  await act(async () => window.dispatchEvent(new Event('online'))); await settle();
  expect(container.textContent).not.toContain('Your file has not been sent.');
});

it('does not change the settings object, which permissions are tied to, for an answer that changes no order', async () => {
  const seen = new Set();
  const Page = () => <SitesRuntimeContext.Consumer>{value => { if (value.credentialsReady) seen.add(value); return <SitesProviderSettings />; }}</SitesRuntimeContext.Consumer>;
  fixture.hold = true; await open(Page);
  await act(async () => { fixture.asked[0].answer(false); }); await settle();
  expect(seen.size).toBe(1);
});

describe('Settings', () => {
  const lines = () => [...container.querySelectorAll('#speech-to-text header p')].map(node => node.textContent);
  const box = name => [...container.querySelectorAll('#speech-to-text label')].find(element => element.textContent.includes(name)).querySelector('input[type=checkbox]');
  const toggle = async name => { await act(async () => box(name).click()); await settle(); };

  it('says the M5 is first because this device is on the tailnet', async () => {
    save(LEGACY); fixture.reachable = true; await open(SitesProviderSettings);
    expect(lines()).toContain('Default order. M5 Tailnet STT is first: this device is on your tailnet.');
    expect(lines()).toContain('Live recording uses M5 Tailnet STT, or Soniox if that server cannot be reached when you start.');
    expect(box('M5 Tailnet STT').checked).toBe(true);
    expect(saved()).toEqual(LEGACY);
  });

  it('says why not when the server does not answer, while it is being asked, and when the browser refuses', async () => {
    fixture.hold = true; await open(SitesProviderSettings);
    expect(lines().at(-1)).toContain('Checking whether');
    await act(async () => { fixture.asked[0].answer(false); }); await settle();
    expect(lines().at(-1)).toBe('Default order. M5 Tailnet STT comes first on a device that can reach its server. This one could not.');
    fixture.hold = false; fixture.permission = Object.assign(new EventTarget(), { state: 'denied' });
    await act(async () => window.dispatchEvent(new Event('online'))); await settle();
    expect(lines().at(-1)).toContain('This browser blocks local network access');
  });

  it('keeps the M5 switched off once the person switches it off, and gives the default back on request', async () => {
    fixture.reachable = true; await open(SitesProviderSettings);
    await toggle('M5 Tailnet STT');
    expect(saved()).toMatchObject({ speech: ['soniox'], speechChosen: true });
    expect(lines().at(-1)).toContain('You chose this order.');
    await act(async () => root.unmount()); root = createRoot(container); await open(SitesNewConversation);
    expect(shown()).toBe('soniox');
    await act(async () => root.unmount()); root = createRoot(container); await open(SitesProviderSettings);
    await press('Use the default order');
    expect(saved()).toMatchObject({ speech: ['soniox'], speechChosen: false });
    expect(box('M5 Tailnet STT').checked).toBe(true);
  });

  it('counts putting Soniox back first, in Settings, as a choice from then on', async () => {
    save({ ...LEGACY, speech: ['soniox', 'm5_tailnet'] }); fixture.reachable = true;
    await open(SitesProviderSettings);
    expect(lines().at(-1)).toContain('this device is on your tailnet');
    await press('Move M5 Tailnet STT down');
    expect(saved()).toMatchObject({ speech: ['soniox', 'm5_tailnet'], speechChosen: true });
    expect(lines().at(-1)).toContain('You chose this order.');
  });

  it('does not turn the default into a chosen order when something else is saved', async () => {
    fixture.reachable = true; await open(SitesProviderSettings);
    await press('+ Add model');
    expect(saved()).toMatchObject({ speech: ['soniox'], speechChosen: false });
    // Leaving the address field without changing the address is not a choice either.
    const address = [...container.querySelectorAll('label')].find(element => element.textContent.startsWith('Tailnet endpoint')).querySelector('input');
    await act(async () => { address.focus(); address.blur(); }); await settle();
    expect(saved().speechChosen).toBe(false);
    expect(lines().at(-1)).toContain('this device is on your tailnet');
  });

  it('keeps the M5 and its address field on screen when another address is saved', async () => {
    fixture.reachable = true; await open(SitesProviderSettings);
    const address = () => [...container.querySelectorAll('label')].find(element => element.textContent.startsWith('Tailnet endpoint'))?.querySelector('input');
    const other = 'https://mistyped.tail4741ad.ts.net:5443/v1/audio/transcriptions';
    fixture.reachable = false;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(address(), other); address().dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { address().focus(); address().blur(); }); await settle();
    expect(saved()).toMatchObject({ speech: ['m5_tailnet', 'soniox'], speechChosen: true, m5TailnetUrl: other });
    expect(address().value).toBe(other);
  });

  const rows = () => [...container.querySelectorAll('#speech-to-text ol > li')];
  const offline = async () => { turnTailscale(false); await act(async () => window.dispatchEvent(new Event('online'))); await settle(); };
  const address = () => [...container.querySelectorAll('label')].find(element => element.textContent.startsWith('Tailnet endpoint'))?.querySelector('input');

  it('cannot be changed before the first answer, because it is not known what would be changed', async () => {
    fixture.hold = true; await open(SitesProviderSettings);
    expect(box('OpenAI').disabled).toBe(true);
    await act(async () => { fixture.asked[0].answer(true); }); await settle();
    expect(box('OpenAI').disabled).toBe(false);
    await toggle('OpenAI');
    expect(saved().speech).toEqual(['m5_tailnet', 'soniox', 'openai']);
  });

  it('does not take a drop that moves nothing for a choice, when the answer changes during a drag', async () => {
    fixture.reachable = true; await open(SitesProviderSettings);
    const event = type => Object.assign(new Event(type, { bubbles: true, cancelable: true }), { dataTransfer: { setData() {} } });
    const soniox = rows()[1];
    await act(async () => soniox.dispatchEvent(event('dragstart')));
    await offline();
    expect(rows()[0].textContent).toContain('M5 Tailnet STT'); // the rows hold still during the drag
    await act(async () => soniox.dispatchEvent(event('drop')));
    await act(async () => soniox.dispatchEvent(event('dragend')));
    expect(saved()).toBeNull();
    expect(rows()[0].textContent).toContain('Soniox');
  });

  it('keeps the address field while it is being edited, when the answer changes', async () => {
    fixture.reachable = true; await open(SitesProviderSettings);
    const field = address();
    await act(async () => field.focus());
    await offline();
    expect(address()).toBe(field);
    await act(async () => field.blur()); await settle();
    expect(address()).toBeUndefined();
    expect(saved()?.speechChosen ?? false).toBe(false);
  });

  it('names a saved address that did not answer, and offers the default one', async () => {
    save({ ...LEGACY, m5TailnetUrl: 'https://mistyped.tail4741ad.ts.net:5443/v1/audio/transcriptions' });
    await open(SitesProviderSettings);
    expect(lines().at(-1)).toContain('at mistyped.tail4741ad.ts.net:5443, the address saved in this browser');
    fixture.reachable = true;
    await press('Use the default address');
    expect(fixture.asked.at(-1).url).toBe(`https://${HOST}/health`);
    expect(lines().at(-1)).toContain('this device is on your tailnet');
    expect(saved()).toMatchObject({ m5TailnetUrl: '', speechChosen: false });
  });

  it('claims no check when the build has no tailnet server to ask', async () => {
    fixture.noServer = true; await open(SitesProviderSettings);
    expect(lines().at(-1)).toBe('Default order.');
    expect(box('OpenAI').disabled).toBe(false);
    expect(fixture.asked).toEqual([]);
  });

  it('asks about the saved address, without the key saved for it', async () => {
    fixture.keys = { m5_tailnet: { key: 'synthetic-m5-token', revision: '1', models: [], modelsFetchedAt: 0 } };
    save({ ...LEGACY, m5TailnetUrl: 'https://other.tail4741ad.ts.net:5443/v1/audio/transcriptions' });
    await open(SitesProviderSettings);
    expect(fixture.asked.map(({ url }) => url)).toEqual(['https://other.tail4741ad.ts.net:5443/health']);
    expect(JSON.stringify(fixture.asked)).not.toContain('synthetic-m5-token');
  });
});
