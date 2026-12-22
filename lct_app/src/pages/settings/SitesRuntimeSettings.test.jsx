// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// Pin the build default so these tests do not depend on a developer's VITE_STT_EDGE_URL.
vi.hoisted(() => { vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions'); });
import SitesProviderSettings from '../../components/settings/SitesProviderSettings';
import SitesMapPrompts from '../../components/settings/SitesMapPrompts';
import SitesRuntimeProvider from '../../contexts/SitesRuntimeProvider';
import { readProviderPreferences } from '../../services/cloud/sitesProviderPreferences';

const saved = vi.hoisted(() => ({ entries: {}, sequence: 0 }));
vi.mock('../../services/cloud/sitesProviderCredentialStore', () => ({
  async readSavedProviderCredentials() { return { entries: { ...saved.entries }, unreadable: false }; },
  async writeSavedProviderKey(id, key, origin) { saved.entries[id] = { key, origin, revision: String(++saved.sequence), models: [], modelsFetchedAt: 0 }; },
  async deleteSavedProviderKey(id) { delete saved.entries[id]; },
  async writeSavedProviderModels(id, revision, models) {
    if (saved.entries[id]?.revision !== revision) return false;
    saved.entries[id] = { ...saved.entries[id], models, modelsFetchedAt: Date.now() };
    return true;
  },
}));

let root, container;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  saved.entries = {};
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function mount(start = '/providers') {
  await act(async () => root.render(<SitesRuntimeProvider>
    <MemoryRouter initialEntries={[start]}>
      <Link to="/providers">Providers</Link><Link to="/prompts">Prompts</Link>
      <Routes><Route path="/providers" element={<SitesProviderSettings />} /><Route path="/prompts" element={<SitesMapPrompts />} /></Routes>
    </MemoryRouter>
  </SitesRuntimeProvider>));
}
const button = label => [...container.querySelectorAll('button')].find(el => (el.getAttribute('aria-label') || el.textContent) === label);
const click = async element => act(async () => element.click());
function field(label) {
  return [...container.querySelectorAll('label')].find(el => el.textContent.trim().startsWith(label))?.querySelector('input,textarea,select');
}
async function type(element, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function choose(select, value) {
  await act(async () => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function saveKey(provider, key) {
  const input = field(provider + ' API key');
  await type(input, key);
  const row = input.closest('li');
  await click([...row.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === 'Save key'));
  expect(input.value).toBe('');
  return row;
}

const providerResponse = (...ids) => Response.json({
  message: `Loaded ${ids.length} models.`, models: ids.map(id => ({ id, label: id })),
});
const modelSelect = rank => container.querySelector(`select[aria-label="${rank} model"]`);
const providerSelect = rank => container.querySelector(`select[aria-label="${rank} provider"]`);
const options = select => [...select.options].map(option => option.value);

it('loads live models on save and restores keys, catalogs and fallback order after remount', async () => {
  fetch.mockResolvedValueOnce(providerResponse('google/gemini-test', 'anthropic/claude-test'));
  fetch.mockResolvedValueOnce(providerResponse('claude-sonnet-5-5'));
  await mount();
  await saveKey('OpenRouter', 'synthetic-router-key');
  await saveKey('Anthropic', 'synthetic-claude-key');
  expect(fetch).toHaveBeenCalledTimes(2);

  await choose(modelSelect('First choice'), 'anthropic/claude-test');
  await click(button('+ Add model'));
  await choose(providerSelect('Fallback 1'), 'anthropic');
  expect(options(modelSelect('Fallback 1'))).toEqual(['', 'claude-sonnet-5-5', '__custom__']);
  await click(button('Move Fallback 1 up'));

  await act(async () => root.unmount());
  root = createRoot(container);
  await mount();
  expect(container.textContent).toContain('Anthropic · Personal key saved · 1 model');
  expect(modelSelect('First choice').value).toBe('claude-sonnet-5-5');
  expect(options(modelSelect('First choice'))).toEqual(['', 'claude-sonnet-5-5', '__custom__']);
  expect(JSON.stringify(localStorage)).not.toContain('synthetic-claude-key');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('refreshes the catalog without silently changing a saved model and removes the cached list with its key', async () => {
  fetch.mockResolvedValueOnce(providerResponse('claude-sonnet-5'));
  fetch.mockResolvedValueOnce(providerResponse('claude-sonnet-5-5'));
  await mount();
  const row = await saveKey('Anthropic', 'synthetic-claude-key');
  await choose(providerSelect('First choice'), 'anthropic');
  expect(modelSelect('First choice').value).toBe('claude-sonnet-5');
  await click([...row.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === 'Refresh models'));
  expect(options(modelSelect('First choice'))).toEqual(['', 'claude-sonnet-5', 'claude-sonnet-5-5', '__custom__']);
  expect(modelSelect('First choice').selectedOptions[0].textContent).toContain('saved ID');
  await click(button('Remove key'));
  expect(container.textContent).toContain('Personal key and cached models removed.');
  expect(options(modelSelect('First choice'))).toEqual(['', 'claude-sonnet-5', '__custom__']);
});

it('refreshes an expired saved catalog in the background and retains it if the provider refuses', async () => {
  vi.useFakeTimers();
  const now = Date.UTC(2026, 10, 25);
  vi.setSystemTime(now);
  saved.entries.anthropic = { key: 'synthetic-claude-key', revision: 'existing', modelsFetchedAt: now - 23 * 60 * 60 * 1000,
    models: [{ id: 'claude-test-cached', label: 'Claude cached' }] };
  await mount();
  await choose(providerSelect('First choice'), 'anthropic');
  expect(fetch).not.toHaveBeenCalled();
  expect(modelSelect('First choice').value).toBe('claude-test-cached');
  expect(button('Test Claude map schema')).toBeUndefined();
  expect(button('Compare both schemas')).toBeUndefined();
  expect(button('Remove key').textContent).toBe('');

  fetch.mockResolvedValueOnce(Response.json({ error: 'Model service unavailable.' }, { status: 502 }));
  await act(async () => { await vi.advanceTimersByTimeAsync(60 * 60 * 1000); });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(options(modelSelect('First choice'))).toContain('claude-test-cached');
  expect(container.textContent).toContain('Model service unavailable.');

  fetch.mockResolvedValueOnce(providerResponse('claude-test-new'));
  await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60 * 1000); });
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(options(modelSelect('First choice'))).toContain('claude-test-new');
  expect(saved.entries.anthropic.modelsFetchedAt).toBe(now + 75 * 60 * 1000);
});

it('shows published Claude token rates alongside model names while saving the same model IDs', async () => {
  fetch.mockResolvedValueOnce(Response.json({ models: [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5' },
    { id: 'claude-unlisted', label: 'Unlisted Claude' },
  ] }));
  await mount();
  await saveKey('Anthropic', 'synthetic-claude-key');
  await choose(providerSelect('First choice'), 'anthropic');
  const select = modelSelect('First choice');
  expect([...select.options].map(option => option.textContent)).toEqual([
    'Site default',
    'Claude Opus 5.5 · $4 in / $20 out',
    'Claude Haiku 5.5 · $0.10–$0.50 in / $0.50–$2.50 out',
    'Claude Haiku 4.5 · $1 in / $5 out',
    'Unlisted Claude (claude-unlisted)',
    'Custom model ID…',
  ]);
  expect(container.textContent).toContain('USD per million tokens');
  await choose(select, 'claude-haiku-4-5-20251001');
  expect(readProviderPreferences().mapChain[0].model).toBe('claude-haiku-4-5-20251001');
});

it('edits and restores the map prompt without contacting the legacy prompt service', async () => {
  await mount('/prompts');
  expect(container.textContent).toContain('Conversation map prompt');
  await type(field('Additional guidance'), 'Trace changes of mind.');
  await click(button('Save guidance'));
  expect(readProviderPreferences().guidance).toBe('Trace changes of mind.');
  await click(button('Restore default'));
  expect(readProviderPreferences().guidance).toBe('');
  expect(fetch).not.toHaveBeenCalled();
});

it('refuses an M5 endpoint on another tailnet out loud and saves one on the owner tailnet', async () => {
  localStorage.setItem('lct.sites.provider-preferences.v1', JSON.stringify({ speech: ['m5_tailnet', 'soniox'] }));
  await mount();
  const input = field('Tailnet endpoint');
  expect(input).not.toBeUndefined();
  const blur = async () => act(async () => { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });

  await type(input, 'https://attacker-box.tailEVIL.ts.net/v1/audio/transcriptions');
  await blur();
  expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/Not saved/);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(readProviderPreferences().m5TailnetUrl).toBe('');

  const own = 'https://other-host.tail4741ad.ts.net:5443/v1/audio/transcriptions';
  await type(input, ` ${own} `);
  await blur();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(readProviderPreferences().m5TailnetUrl).toBe(own);
});

it('shows a plain note instead of crashing when the build default names no tailnet', async () => {
  vi.stubEnv('VITE_STT_EDGE_URL', 'stt.example.com/v1/audio/transcriptions'); // malformed: no scheme
  vi.resetModules();
  try {
    const { default: FreshSettings } = await import('../../components/settings/SitesProviderSettings');
    const { default: FreshProvider } = await import('../../contexts/SitesRuntimeProvider');
    localStorage.setItem('lct.sites.provider-preferences.v1', JSON.stringify({ speech: ['m5_tailnet', 'soniox'] }));
    await act(async () => root.render(<FreshProvider><MemoryRouter><FreshSettings /></MemoryRouter></FreshProvider>));
    expect(container.textContent).toContain('cannot be changed here');
    expect(field('Tailnet endpoint')).toBeUndefined();
  } finally {
    vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions');
    vi.resetModules();
  }
});

it('tests the M5 Tailnet STT endpoint from the providers screen', async () => {
  fetch.mockResolvedValueOnce(Response.json({
    engine: 'fluidaudio-parakeet',
    model: 'parakeet-tdt-0.6b-v3',
    diarization: 'ready',
    status: 'healthy',
  }));
  await mount();
  const checkbox = [...container.querySelectorAll('label')]
    .find(el => el.textContent.includes('M5 Tailnet STT'))
    ?.querySelector('input[type="checkbox"]');
  await click(checkbox);
  await click(button('Test endpoint'));
  expect(fetch).toHaveBeenCalledWith(
    'https://adityas-macbook-pro.tail4741ad.ts.net:5443/health',
    expect.objectContaining({ method: 'GET' }),
  );
  expect(container.textContent).toContain('fluidaudio-parakeet');
  expect(container.textContent).toContain('diarization: ready');
});

it('reorders Speech-to-text and Intelligence fallback chains via drag-and-drop', async () => {
  await mount();
  const m5Checkbox = [...container.querySelectorAll('label')]
    .find(el => el.textContent.includes('M5 Tailnet STT'))
    ?.querySelector('input[type="checkbox"]');
  await click(m5Checkbox);
  // Turning the M5 on puts it first (enableSpeechProvider); dragging Soniox above it puts it back.
  expect(readProviderPreferences().speech).toEqual(['m5_tailnet', 'soniox']);

  const speechRows = [...container.querySelectorAll('#speech-to-text ol > li')];
  await act(async () => {
    speechRows[1].dispatchEvent(new Event('dragstart', { bubbles: true }));
    speechRows[0].dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
    speechRows[0].dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    speechRows[1].dispatchEvent(new Event('dragend', { bubbles: true }));
  });
  expect(readProviderPreferences().speech).toEqual(['soniox', 'm5_tailnet']);

  await click(button('+ Add model'));
  await choose(providerSelect('Fallback 1'), 'anthropic');
  expect(readProviderPreferences().mapChain.map(r => r.backend)).toEqual(['openrouter', 'anthropic']);

  const mapRows = [...container.querySelectorAll('#intelligence ol > li')];
  await act(async () => {
    mapRows[1].dispatchEvent(new Event('dragstart', { bubbles: true }));
    mapRows[0].dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }));
    mapRows[0].dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }));
    mapRows[1].dispatchEvent(new Event('dragend', { bubbles: true }));
  });
  expect(readProviderPreferences().mapChain.map(r => r.backend)).toEqual(['anthropic', 'openrouter']);
});

// Test intent (provider key rows):
// - At rest each provider is one line: its name, whether a personal key is saved and how many models it loaded.
//   The key form stays hidden until asked for, and hides again after a save.
// - Test checks the saved key through the existing no-spend provider check, reports the provider's answer and
//   the measured round trip, and never offers itself where there is no saved key to check.
const keyRow = name => [...container.querySelectorAll('#intelligence li')].find(row => row.textContent.includes(name));
const seedKey = (id, models = []) => { saved.entries[id] = { key: `synthetic-${id}-key`, revision: 'existing', models, modelsFetchedAt: Date.now() }; };

it('shows each provider as one summary line and keeps the key form closed until asked for', async () => {
  seedKey('anthropic', [{ id: 'claude-a', label: 'Claude A' }, { id: 'claude-b', label: 'Claude B' }]);
  await mount();
  const row = keyRow('Anthropic');
  expect(row.textContent).toContain('Anthropic · Personal key saved · 2 models');
  const form = row.querySelector('form');
  expect(form.hidden).toBe(true);
  const edit = button('Edit Anthropic key');
  expect(edit.getAttribute('aria-expanded')).toBe('false'); expect(edit.getAttribute('aria-controls')).toBe(form.id);
  await click(edit);
  expect(form.hidden).toBe(false);
  expect(button('Done editing Anthropic key').getAttribute('aria-expanded')).toBe('true');
  await click(button('Done editing Anthropic key'));
  expect(form.hidden).toBe(true);

  const gemini = keyRow('Gemini');
  expect(gemini.textContent).toContain('Site configuration');
  expect(gemini.textContent).not.toContain('Personal key saved');
  expect(gemini.querySelector('form').hidden).toBe(true);
  expect(button('Add Gemini key')).toBeTruthy();
  expect(button('Test Gemini key')).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});

it('closes the key form after a save and reports the save beside the summary', async () => {
  fetch.mockResolvedValueOnce(providerResponse('claude-sonnet-5'));
  await mount();
  await click(button('Add Anthropic key'));
  const row = await saveKey('Anthropic', 'synthetic-claude-key');
  expect(row.querySelector('form').hidden).toBe(true);
  expect(row.textContent).toContain('Key saved in this browser.');
  expect(row.textContent).toContain('Anthropic · Personal key saved · 1 model');
});

it('tests a saved key against its provider and reports the answer with the measured round trip', async () => {
  seedKey('anthropic', [{ id: 'claude-a', label: 'Claude A' }]);
  let respond;
  fetch.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  await mount();
  await click(button('Test Anthropic key'));
  expect(button('Test Anthropic key').disabled).toBe(true);
  expect(button('Test Anthropic key').textContent).toBe('Testing…');
  const [path, init] = fetch.mock.calls[0];
  expect(path).toBe('/api/cloud/providers/check');
  expect(init.method).toBe('POST');
  expect(JSON.parse(init.body)).toEqual({ backend: 'anthropic', key: 'synthetic-anthropic-key' });
  await act(async () => respond(Response.json({ message: 'Provider access confirmed. Loaded 2 models. Usage and billing were not tested.',
    models: [{ id: 'claude-a', label: 'Claude A' }, { id: 'claude-c', label: 'Claude C' }] })));
  const row = keyRow('Anthropic');
  const result = [...row.querySelectorAll('[role=status]')].find(el => el.textContent.includes('Provider access confirmed'));
  expect(result.textContent).toMatch(/Usage and billing were not tested\. Round trip \d+(\.\d)? (ms|s), through this site\./);
  expect(result.className).toContain('emerald');
  expect(row.textContent).toContain('Personal key saved · 2 models');
  expect(button('Test Anthropic key').disabled).toBe(false);
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('shows the provider’s refusal when a saved key fails its test, and drops the result once the key is replaced', async () => {
  seedKey('openrouter');
  fetch.mockResolvedValueOnce(Response.json({ error: 'The provider’s model check returned HTTP 401. Check the key and its permissions.' }, { status: 502 }));
  await mount();
  await click(button('Test OpenRouter key'));
  const row = keyRow('OpenRouter');
  const failed = [...row.querySelectorAll('[role=status]')].find(el => el.textContent.includes('HTTP 401'));
  expect(failed.className).toContain('rose');
  expect(failed.textContent).toContain('Round trip');
  expect(row.textContent).toContain('OpenRouter · Personal key saved');
  fetch.mockResolvedValueOnce(providerResponse('openrouter/model-a'));
  await click(button('Edit OpenRouter key'));
  await saveKey('OpenRouter', 'synthetic-replacement-key');
  expect(row.textContent).not.toContain('HTTP 401');
});

it('offers Test for a saved speech key but leaves the M5 endpoint to its own reachability test', async () => {
  seedKey('soniox'); seedKey('m5_tailnet');
  localStorage.setItem('lct.sites.provider-preferences.v1', JSON.stringify({ ...readProviderPreferences(), speech: ['soniox', 'm5_tailnet'] }));
  await mount();
  expect(button('Test Soniox key')).toBeTruthy();
  expect(button('Test M5 Tailnet STT key')).toBeUndefined();
  // The key check knows nothing about the M5 server, so its form offers no "Test connection" either.
  expect(button('Test connection')).toBeUndefined();
  expect(button('Test endpoint')).toBeTruthy();
});

it('discards an unsaved key when its form is closed, and when the saved key is removed', async () => {
  seedKey('anthropic');
  await mount();
  await click(button('Edit Anthropic key'));
  const input = field('Anthropic API key');
  await type(input, 'synthetic-unsaved-draft');
  await click(button('Done editing Anthropic key'));
  expect(input.value).toBe('');
  await click(button('Edit Anthropic key'));
  await type(input, 'synthetic-second-draft');
  await click([...keyRow('Anthropic').querySelectorAll('button')].find(el => el.getAttribute('aria-label') === 'Remove key'));
  expect(input.value).toBe('');
  expect(container.innerHTML).not.toContain('synthetic-second-draft');
});

it('clears an earlier "Key saved" line when a test of that key fails, and blocks Test while models are refreshing', async () => {
  fetch.mockResolvedValueOnce(providerResponse('claude-sonnet-5'));
  await mount();
  await click(button('Add Anthropic key'));
  const row = await saveKey('Anthropic', 'synthetic-claude-key');
  expect(row.textContent).toContain('Key saved in this browser.');
  fetch.mockResolvedValueOnce(Response.json({ error: 'The provider’s model check returned HTTP 401.' }, { status: 502 }));
  await click(button('Test Anthropic key'));
  expect(row.textContent).toContain('HTTP 401');
  expect(row.textContent).not.toContain('Key saved in this browser.');
  let respond;
  fetch.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  await click([...row.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === 'Refresh models'));
  expect(button('Test Anthropic key').disabled).toBe(true);
  await act(async () => respond(providerResponse('claude-sonnet-5')));
  expect(button('Test Anthropic key').disabled).toBe(false);
});

it('reorders nothing when a drop did not begin as a drag in the same list', async () => {
  await mount();
  await click([...container.querySelectorAll('label')].find(el => el.textContent.includes('M5 Tailnet STT')).querySelector('input[type="checkbox"]'));
  await click(button('+ Add model'));
  await choose(providerSelect('Fallback 1'), 'anthropic');
  const speechRows = [...container.querySelectorAll('#speech-to-text ol > li')];
  const mapRows = [...container.querySelectorAll('#intelligence ol > li')];
  expect(speechRows[1].draggable).toBe(true); expect(mapRows[1].draggable).toBe(true);
  const order = () => [readProviderPreferences().speech, readProviderPreferences().mapChain.map(route => route.backend)];
  const before = [['m5_tailnet', 'soniox'], ['openrouter', 'anthropic']];
  expect(order()).toEqual(before);
  const drop = text => Object.assign(new Event('drop', { bubbles: true, cancelable: true }), { dataTransfer: { getData: () => text } });
  // Text or a file dropped on a field inside a row: there is no drag in progress, whatever the data says.
  const stray = [drop(''), drop('0'), drop('0')];
  await act(async () => { mapRows[1].dispatchEvent(stray[0]); mapRows[1].dispatchEvent(stray[1]); speechRows[1].dispatchEvent(stray[2]); });
  expect(order()).toEqual(before);
  // Left alone, so the field underneath still receives what was dropped on it.
  expect(stray.map(event => event.defaultPrevented)).toEqual([false, false, false]);
  // A speech row dragged over to the model list carries its own index; the model list must not act on it.
  await act(async () => {
    speechRows[1].dispatchEvent(new Event('dragstart', { bubbles: true }));
    mapRows[0].dispatchEvent(drop('1'));
    speechRows[1].dispatchEvent(new Event('dragend', { bubbles: true }));
  });
  expect(order()).toEqual(before);
});

it('drops an M5 endpoint test result when the address was edited while the test ran', async () => {
  localStorage.setItem('lct.sites.provider-preferences.v1', JSON.stringify({ ...readProviderPreferences(), speech: ['soniox', 'm5_tailnet'] }));
  let respond;
  fetch.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
  await mount();
  await click(button('Test endpoint'));
  expect(button('Testing…')).toBeTruthy();
  await type(field('Tailnet endpoint'), 'https://other-node.tailnet.ts.net:5443/v1/audio/transcriptions');
  await act(async () => respond(Response.json({ engine: 'fluidaudio-parakeet', status: 'healthy' })));
  expect(container.textContent).not.toContain('Connected in');
  expect(button('Test endpoint')).toBeTruthy();
});

// Test intent (live recording provider in Settings; tests/intent/sites-provider-settings.md):
// - Turning the M5 on puts it first; every other provider joins at the end; a saved order is shown as saved.
// - Settings says which provider a live recording uses, from the same rule the recording page applies,
//   so it never names a provider that cannot transcribe live.
// - An order changed in another tab is shown here without a reload.
const speechBox = name => [...container.querySelectorAll('#speech-to-text label')].find(el => el.textContent.includes(name)).querySelector('input[type="checkbox"]');
const liveLine = () => [...container.querySelectorAll('#speech-to-text header p')].map(node => node.textContent).find(text => text.startsWith('Live recording'));

it('says which provider live recording uses for the order shown, and puts the M5 first when it is turned on', async () => {
  await mount();
  expect(readProviderPreferences().speech).toEqual(['soniox']);
  expect(liveLine()).toBe('Live recording uses Soniox.');
  await click(speechBox('OpenAI'));
  expect(readProviderPreferences().speech).toEqual(['soniox', 'openai']);
  expect(liveLine()).toBe('Live recording uses Soniox.');
  await click(speechBox('M5 Tailnet STT'));
  expect(readProviderPreferences().speech).toEqual(['m5_tailnet', 'soniox', 'openai']);
  expect(liveLine()).toBe('Live recording uses M5 Tailnet STT, or Soniox if that server cannot be reached when you start.');
  await click(button('Move M5 Tailnet STT down'));
  expect(readProviderPreferences().speech).toEqual(['soniox', 'm5_tailnet', 'openai']);
  expect(liveLine()).toBe('Live recording uses Soniox, or M5 Tailnet STT whenever Soniox is unavailable.');
  await click(speechBox('Soniox'));
  expect(readProviderPreferences().speech).toEqual(['m5_tailnet', 'openai']);
  expect(liveLine()).toBe('Live recording uses M5 Tailnet STT.');
  await click(speechBox('M5 Tailnet STT'));
  expect(readProviderPreferences().speech).toEqual(['openai']);
  expect(liveLine()).toBe('Live recording saves audio only: none of the enabled providers can transcribe live.');
});

it('shows a saved order as saved, with the M5 below Soniox', async () => {
  localStorage.setItem('lct.sites.provider-preferences.v1', JSON.stringify({ ...readProviderPreferences(), speech: ['soniox', 'm5_tailnet'],
    m5TailnetUrl: 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions' }));
  await mount();
  expect(readProviderPreferences().speech).toEqual(['soniox', 'm5_tailnet']);
  expect([...container.querySelectorAll('#speech-to-text ol > li')].slice(0, 2).map(row => row.textContent.includes('Soniox'))).toEqual([true, false]);
  expect(liveLine()).toContain('Live recording uses Soniox');
});

it('shows a provider order changed in another tab without a reload', async () => {
  await mount();
  expect(liveLine()).toBe('Live recording uses Soniox.');
  const changed = JSON.stringify({ ...readProviderPreferences(), speech: ['m5_tailnet', 'soniox'] });
  localStorage.setItem('lct.sites.provider-preferences.v1', changed);
  // What the browser sends to every other tab of the Site when one tab writes.
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: 'lct.sites.provider-preferences.v1', newValue: changed, storageArea: localStorage })));
  expect(liveLine()).toBe('Live recording uses M5 Tailnet STT, or Soniox if that server cannot be reached when you start.');
  // A write to some other key, or to this key in session storage, changes nothing here.
  localStorage.setItem('lct.sites.provider-preferences.v1', JSON.stringify({ ...readProviderPreferences(), speech: ['soniox'] }));
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated', storageArea: localStorage })));
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: 'lct.sites.provider-preferences.v1', storageArea: sessionStorage })));
  expect(liveLine()).toContain('M5 Tailnet STT');
  // Site data cleared in another tab arrives with no key: back to the defaults.
  localStorage.clear();
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: null, storageArea: localStorage })));
  expect(liveLine()).toBe('Live recording uses Soniox.');
});

it('drops an M5 endpoint test result when another tab saves a different address, and keeps one for a test started here', async () => {
  localStorage.setItem('lct.sites.provider-preferences.v1', JSON.stringify({ ...readProviderPreferences(), speech: ['m5_tailnet', 'soniox'] }));
  fetch.mockResolvedValue(new Response(JSON.stringify({ status: 'ok' }), { status: 200, headers: { 'content-type': 'application/json' } }));
  await mount();
  // Nothing was saved yet, so this test also saves the default address; its own result must survive that.
  await click(button('Test endpoint'));
  const result = () => container.querySelector('#speech-to-text [role=status]');
  expect(result()).toBeTruthy();
  const other = 'https://other-node.tail4741ad.ts.net:5443/v1/audio/transcriptions';
  const changed = JSON.stringify({ ...readProviderPreferences(), m5TailnetUrl: other });
  localStorage.setItem('lct.sites.provider-preferences.v1', changed);
  await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: 'lct.sites.provider-preferences.v1', newValue: changed, storageArea: localStorage })));
  expect(field('Tailnet endpoint').value).toBe(other);
  expect(result()).toBeNull();
});

it('validates M5 Bridge URL, stores Bearer token encrypted outside localStorage, tests M5 status, and populates M5 Ollama models', async () => {
  await mount();
  const urlInput = field('M5 Bridge URL');
  expect(urlInput).not.toBeUndefined();
  const blur = async () => act(async () => { urlInput.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });

  // Untrusted Funnel host rejected out loud
  await type(urlInput, 'https://attacker-box.tailEVIL.ts.net:5449');
  await blur();
  expect(container.querySelector('#m5-bridge-url-error')?.textContent).toMatch(/Not saved/);
  expect(readProviderPreferences().talkMapBridgeUrl).toBe('');

  // Trusted tailnet host accepted
  const bridge = 'https://adityas-macbook-pro.tail4741ad.ts.net:5449';
  await type(urlInput, ` ${bridge}/ `);
  await blur();
  expect(container.querySelector('#m5-bridge-url-error')).toBeNull();
  expect(readProviderPreferences().talkMapBridgeUrl).toBe(bridge);

  // Test without token -> Token Required
  fetch.mockResolvedValueOnce(Response.json({
    ok: true, service: 'TalkMap', version: '0.4.0', authRequired: true, authenticated: false,
  }));
  await click(button('Test M5 connection'));
  expect(container.textContent).toContain('Token Required');

  // Save Bearer token into credential store (never localStorage)
  const tokenInput = field('M5 Bridge token');
  await type(tokenInput, 'm5-secret-bridge-token');
  await click(button('Save token'));
  expect(saved.entries.talkmap_bridge?.key).toBe('m5-secret-bridge-token');
  expect(JSON.stringify(localStorage)).not.toContain('m5-secret-bridge-token');

  // Test with token -> M5 Connected + Ollama models + SraVaani status
  fetch.mockResolvedValueOnce(Response.json({
    ok: true, service: 'TalkMap', version: '0.4.0', authRequired: true, authenticated: true, defaultModel: 'qwen3:14b',
  }));
  fetch.mockResolvedValueOnce(Response.json({
    ok: true, defaultModel: 'qwen3:14b', models: ['qwen3:14b', 'llama3.3:70b'],
  }));
  fetch.mockResolvedValueOnce(Response.json({
    ok: true, engines: { fluidaudio: { ready: true }, sravaani: { ready: true, languages: ['ml', 'manglish'] } },
  }));
  await click(button('Test M5 connection'));
  expect(container.textContent).toContain('M5 Connected');
  expect(container.textContent).toContain('SraVaani (ml/manglish) ready');

  // Select m5_ollama in Intelligence fallback order and see discovered models
  await choose(providerSelect('First choice'), 'm5_ollama');
  expect(options(modelSelect('First choice'))).toContain('qwen3:14b');
  expect(options(modelSelect('First choice'))).toContain('llama3.3:70b');
});

it('never forwards the previous token to a different valid bridge, including a draft address', async () => {
  const first = 'https://one.tail4741ad.ts.net:5449';
  const next = 'https://two.tail4741ad.ts.net:5449';
  await mount();
  const url = field('M5 Bridge URL');
  await type(url, first);
  await act(async () => url.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  await type(field('M5 Bridge token'), 'synthetic-fixture');
  await click(button('Save token'));
  expect(saved.entries.talkmap_bridge.key).toBe('synthetic-fixture');
  fetch.mockResolvedValue(Response.json({ ok: true, service: 'TalkMap', authRequired: true, authenticated: false }));
  await click(button('Test M5 connection'));
  expect(fetch.mock.calls.at(-1)[1].headers.Authorization).toBe('Bearer synthetic-fixture');
  await type(url, next);
  await click(button('Test M5 connection'));
  expect(fetch.mock.calls.at(-1)[0]).toBe(next + '/health');
  expect(fetch.mock.calls.at(-1)[1].headers.Authorization).toBeUndefined();
  expect(container.textContent).not.toContain('Saved in this browser');
});
