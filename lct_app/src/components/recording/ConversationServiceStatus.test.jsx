// Intent: tests/intent/sites-conversation-controls.md. Synthetic health; no providers.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ConversationServiceStatus from './ConversationServiceStatus.jsx';
let root, host;
beforeEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  vi.stubGlobal('fetch', vi.fn(async path => new Response(JSON.stringify({ service: path.split('/').at(-1), enabled: true, reachable: true, available: true, allowance: 'unknown', checked_at: Date.now(), latency_ms: 123, detail: 'API responded.' })))); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const render = async (props = {}) => act(async () => root.render(<ConversationServiceStatus backend="openrouter" onRefresh={() => {}} {...props} />));
it('shows uncertain readiness, latency on focus, and only actual operation evidence as green', async () => {
  await render();
  expect(host.querySelectorAll('button[aria-label*="Available"]')).toHaveLength(2);
  await act(async () => host.querySelector('button').focus());
  expect(host.textContent).toContain('API check: 123 ms'); expect(host.textContent).toContain('Credit balance unavailable');
  await render({ voice: { service: 'soniox', at: Date.now() + 1, ok: true }, inference: { service: 'openrouter', at: Date.now() + 1, ok: true } });
  expect(host.querySelectorAll('button[aria-label*="Working"]')).toHaveLength(2);
  await render({ backend: 'gemini', inference: { service: 'openrouter', at: Date.now() + 1, ok: true } });
  expect(host.querySelectorAll('button[aria-label*="Working"]')).toHaveLength(0);
  expect(fetch.mock.calls.every(([, init]) => !init.method || init.method === 'GET')).toBe(true);
});
it('bounds an uncooperative fetch and never turns unknown status green', async () => {
  vi.useFakeTimers(); fetch.mockImplementation(() => new Promise(() => {})); await render();
  await act(async () => vi.advanceTimersByTimeAsync(8001));
  expect(host.querySelectorAll('button[aria-label*="Not reachable"]')).toHaveLength(2);
});
it('displays disabled and malformed status without claiming readiness', async () => {
  fetch.mockImplementation(async path => new Response(JSON.stringify(path.includes('soniox') ? { service: 'soniox', enabled: false, reachable: false, checked_at: Date.now() } : { enabled: true })));
  await render(); expect(host.querySelector('button[aria-label*="Switched off"]')).toBeTruthy(); expect(host.querySelector('button[aria-label*="Not reachable"]')).toBeTruthy();
});

it('does not confuse a busy self-held session with provider failure or use server clock for freshness', async () => {
  fetch.mockImplementation(async path => new Response(JSON.stringify({ service: path.split('/').at(-1), enabled: true, available: false, reachable: false, capacity: 'busy', allowance: 'unknown', checked_at: Date.now() - 600000 })));
  await render(); expect(host.querySelectorAll('button[aria-label*="Busy"]')).toHaveLength(2);
  await render({ voice: { service: 'soniox', at: Date.now() - 100, ok: true }, inference: { service: 'openrouter', at: Date.now() - 100, ok: true } });
  expect(host.querySelectorAll('button[aria-label*="Working"]')).toHaveLength(2);
  expect(host.querySelectorAll('button[aria-label*="Not reachable"]')).toHaveLength(0);
});

it.each([
  ['available', 'Account balance checked: credit available.'],
  ['exhausted', 'Account balance checked: no credit remains.'],
  ['permission_required', 'Account balance check refused. OpenRouter requires management-key access.'],
  ['unavailable', 'Account balance check could not finish.'],
])('shows the actual same-check account result for %s', async (balance, copy) => {
  fetch.mockImplementation(async path => new Response(JSON.stringify({ service: path.split('/').at(-1), enabled: true, reachable: true, available: true,
    allowance: balance === 'exhausted' ? 'exhausted' : 'key_available', account_balance: balance, checked_at: Date.now() })));
  await render(); await act(async () => host.querySelector('button[aria-label^="Map making"]').focus());
  expect(host.textContent).toContain(copy);
  expect(host.textContent).not.toContain('Account credit balance unknown');
  expect(host.querySelector('button[aria-label*="Working"]')).toBeNull();
  if (balance === 'exhausted') expect(host.querySelector('button[aria-label^="Map making: Not available right now"]')).toBeTruthy();
});

// The live Site's own responses on 2026-11-05: the Soniox key may not list models, and map making was at its shared limit.
const live = { soniox: { service: 'soniox', enabled: true, available: true, reachable: false, allowance: 'unknown', probe: 'model_listing', access: 'permission_denied', detail: 'This key cannot list Soniox models. Transcription permissions have not been checked.', latency_ms: 595 },
  openrouter: { service: 'openrouter', enabled: true, available: false, reachable: false, allowance: 'unknown', capacity: 'exhausted', detail: 'The shared attempt limit has been reached.' } };
const popover = service => host.querySelector(`#status-${service}`);
const shown = service => [...popover(service).children].filter(node => node.tagName === 'P').map(node => node.textContent).join(' ');

it('tells a visitor what they can do and keeps the provider check under Details', async () => {
  fetch.mockImplementation(async path => new Response(JSON.stringify({ ...live[path.split('/').at(-1)], checked_at: Date.now() })));
  await render();
  const voice = host.querySelector('button[aria-label^="Live transcription"]'), map = host.querySelector('button[aria-label^="Map making"]');
  expect(voice.getAttribute('aria-label')).toBe('Live transcription: Available');
  expect(voice.querySelector('span').className).not.toContain('rose');
  expect(map.getAttribute('aria-label')).toBe('Map making: Not available right now');
  expect(map.querySelector('span').className).not.toContain('rose');
  await act(async () => voice.focus());
  expect(shown('soniox')).toContain('Live transcription is ready');
  expect(shown('soniox')).not.toContain('Soniox models');
  expect(popover('soniox').querySelector('details').textContent).toContain('This key cannot list Soniox models');
  await act(async () => map.focus());
  expect(shown('openrouter')).toContain('Map making has reached its shared limit. You can still record audio.');
  expect(shown('openrouter')).not.toContain('attempt limit');
});

// Test intent (review round 9): the map indicator knows only about map making. One shared budget covers maps
// and live transcription, so when it is used up or paused both shared services close together, and a map
// sentence that added "the transcript still works" was untrue on the same page that said live transcription
// was closed. The map sentence promises only what holds whatever the other service is doing.
it('does not promise a transcript from the map indicator when a used-up shared budget has closed both services', async () => {
  fetch.mockImplementation(async path => new Response(JSON.stringify({ service: path.split('/').at(-1), enabled: true, available: false, reachable: false,
    allowance: 'unknown', capacity: 'exhausted', detail: 'The shared budget ($10.00) has been reached.', checked_at: Date.now() })));
  await render();
  await act(async () => host.querySelector('button[aria-label^="Live transcription"]').focus());
  expect(shown('soniox')).toContain('Live transcription has reached its shared limit. You can still record audio.');
  await act(async () => host.querySelector('button[aria-label^="Map making"]').focus());
  expect(shown('openrouter')).toBe('Map making: Not available right now Map making has reached its shared limit. You can still record audio.');
  expect(host.textContent).not.toMatch(/transcript still work/);
});

it('still reports a key that fails authentication as not reachable', async () => {
  fetch.mockImplementation(async path => new Response(JSON.stringify(path.includes('soniox') ? { ...live.soniox, access: 'unauthenticated', checked_at: Date.now() } : { ...live.openrouter, checked_at: Date.now() })));
  await render();
  expect(host.querySelector('button[aria-label^="Live transcription"]').getAttribute('aria-label')).toBe('Live transcription: Not reachable');
  expect(host.querySelector('button[aria-label^="Live transcription"] span').className).toContain('rose');
});

it('keeps a live transcript green across a refresh that only says the key cannot list models', async () => {
  vi.useFakeTimers();
  fetch.mockImplementation(async path => new Response(JSON.stringify({ ...live[path.split('/').at(-1)], checked_at: Date.now() })));
  await render({ voice: { service: 'soniox', at: Date.now() + 1, ok: true, detail: 'Transcript is receiving words from Soniox.' } });
  expect(host.querySelector('button[aria-label^="Live transcription"]').getAttribute('aria-label')).toBe('Live transcription: Working');
  await act(async () => vi.advanceTimersByTimeAsync(60_000)); // the background refresh lands after the evidence
  expect(host.querySelector('button[aria-label^="Live transcription"]').getAttribute('aria-label')).toBe('Live transcription: Working');
});

// Critique 2026-11-25 issue 3: /new stops promising a transcript when the voice check reports the shared limit.
it('reports the live transcription state to the page, including the shared limit', async () => {
  const onVoiceState = vi.fn();
  fetch.mockImplementation(async path => new Response(JSON.stringify(path.includes('soniox')
    ? { service: 'soniox', enabled: true, available: false, reachable: false, capacity: 'exhausted', allowance: 'unknown', checked_at: Date.now() }
    : { service: 'openrouter', enabled: true, available: true, reachable: true, allowance: 'unknown', checked_at: Date.now() })));
  await render({ onVoiceState });
  expect(onVoiceState).toHaveBeenLastCalledWith('limited');
  expect(host.querySelector('button[aria-label="Live transcription: Not available right now"]')).toBeTruthy();
});
it('reports a fresh shared limit even right after a failed attempt', async () => {
  const onVoiceState = vi.fn();
  fetch.mockImplementation(async path => new Response(JSON.stringify(path.includes('soniox')
    ? { service: 'soniox', enabled: true, available: false, reachable: false, allowance: 'exhausted', checked_at: Date.now() }
    : { service: 'openrouter', enabled: true, available: true, reachable: true, allowance: 'unknown', checked_at: Date.now() })));
  await render({ onVoiceState, voice: { service: 'soniox', ok: false, at: Date.now(), detail: 'Transcription stopped with an error.' } });
  expect(onVoiceState).toHaveBeenLastCalledWith('limited');
  // The indicator itself still describes the failed attempt.
  expect(host.querySelector('button[aria-label="Live transcription: Last attempt failed"]')).toBeTruthy();
});
it('keeps asking about Soniox while another provider is shown, so the page learns when the shared limit is reached and when it lifts', async () => {
  vi.useFakeTimers();
  const onVoiceState = vi.fn();
  let soniox = { capacity: 'exhausted' };
  fetch.mockImplementation(async path => new Response(JSON.stringify({ service: path.split('/').at(-1), enabled: true, available: true, reachable: true, allowance: 'unknown', checked_at: Date.now(), ...(path.includes('soniox') ? soniox : {}) })));
  await render({ voiceService: 'm5_tailnet', personalVoice: true, watchSoniox: true, onVoiceState });
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(fetch.mock.calls.map(call => call[0])).toContain('/api/cloud/health/soniox');
  expect(onVoiceState).toHaveBeenLastCalledWith('limited');
  // The indicator itself still describes the M5.
  expect(host.querySelector('button[aria-label="Live transcription: M5 Tailnet selected"]')).toBeTruthy();
  soniox = {};
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(onVoiceState).toHaveBeenLastCalledWith('idle');
});
it('reports that shared Soniox calls are paused, and resumed, while another provider is shown', async () => {
  vi.useFakeTimers();
  const onVoiceState = vi.fn();
  let soniox = { available: false, reachable: false, capacity: 'paused' };
  fetch.mockImplementation(async path => new Response(JSON.stringify({ service: path.split('/').at(-1), enabled: true, available: true, reachable: true, allowance: 'unknown', checked_at: Date.now(), ...(path.includes('soniox') ? soniox : {}) })));
  await render({ voiceService: 'm5_tailnet', personalVoice: true, watchSoniox: true, onVoiceState });
  await act(async () => vi.advanceTimersByTimeAsync(0));
  expect(onVoiceState).toHaveBeenLastCalledWith('paused');
  soniox = {};
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(onVoiceState).toHaveBeenLastCalledWith('idle');
});
it('does not ask about Soniox behind another provider unless the page wants it', async () => {
  const onVoiceState = vi.fn();
  await render({ voiceService: 'm5_tailnet', personalVoice: true, onVoiceState });
  expect(fetch.mock.calls.map(call => call[0])).not.toContain('/api/cloud/health/soniox');
  expect(onVoiceState).not.toHaveBeenCalled();
});
it('lets a newer successful attempt outrank an older exhausted check', async () => {
  const onVoiceState = vi.fn();
  fetch.mockImplementation(async path => new Response(JSON.stringify(path.includes('soniox')
    ? { service: 'soniox', enabled: true, available: false, reachable: false, allowance: 'exhausted', checked_at: Date.now() }
    : { service: 'openrouter', enabled: true, available: true, reachable: true, allowance: 'unknown', checked_at: Date.now() })));
  await render({ onVoiceState, voice: { service: 'soniox', ok: true, at: Date.now() + 5_000, detail: 'Words arrived.' } });
  expect(onVoiceState).toHaveBeenLastCalledWith('ready');
});

// Test intent (review round 8, PAUSED-SHAPE): when the shared budget cannot be read (a setting that is not
// valid, or missing storage) the Worker pauses shared calls on purpose and health says capacity "paused".
// The indicator must say so: the check did reach the service, so "Not reachable" and "could not reach" are
// untrue. The page is told too, so it stops offering a transcript it cannot start. The unrelated
// credit-balance line is left out.
const pausedReply = service => ({ service, enabled: true, available: false, reachable: false, allowance: 'unknown', capacity: 'paused',
  detail: 'Shared calls are paused: the shared budget setting is not valid.', checked_at: Date.now() });
it('says shared calls are paused, not that the check could not reach the service', async () => {
  const onVoiceState = vi.fn();
  fetch.mockImplementation(async path => new Response(JSON.stringify(pausedReply(path.split('/').at(-1)))));
  await render({ onVoiceState });
  const voice = host.querySelector('button[aria-label^="Live transcription"]'), map = host.querySelector('button[aria-label^="Map making"]');
  expect(voice.getAttribute('aria-label')).toBe('Live transcription: Paused');
  expect(map.getAttribute('aria-label')).toBe('Map making: Paused');
  expect(voice.querySelector('span').className).not.toContain('rose');
  expect(map.querySelector('span').className).not.toContain('rose');
  await act(async () => voice.focus());
  expect(shown('soniox')).toContain('Shared live transcription is paused on this Site. You can still record audio.');
  expect(popover('soniox').querySelector('details').textContent).toContain('Shared calls are paused: the shared budget setting is not valid.');
  await act(async () => map.focus());
  // The same pause has closed live transcription, so the map sentence must not say the transcript works.
  expect(shown('openrouter')).toBe('Map making: Paused Shared map making is paused on this Site. You can still record audio.');
  expect(host.textContent).not.toMatch(/could not reach|Not reachable|shared limit|Credit balance|transcript still work/);
  // The page records audio only while this lasts.
  expect(onVoiceState).toHaveBeenLastCalledWith('paused');
});
it('reports a fresh pause even right after a failed attempt, and lets a newer success outrank it', async () => {
  const onVoiceState = vi.fn();
  fetch.mockImplementation(async path => new Response(JSON.stringify(pausedReply(path.split('/').at(-1)))));
  await render({ onVoiceState, voice: { service: 'soniox', ok: false, at: Date.now(), detail: 'Transcription stopped with an error.' } });
  expect(onVoiceState).toHaveBeenLastCalledWith('paused');
  expect(host.querySelector('button[aria-label="Live transcription: Last attempt failed"]')).toBeTruthy();
  await render({ onVoiceState, voice: { service: 'soniox', ok: true, at: Date.now() + 5_000, detail: 'Words arrived.' } });
  expect(onVoiceState).toHaveBeenLastCalledWith('ready');
});
it('still says not reachable for a reply that is unavailable without saying why', async () => {
  fetch.mockImplementation(async path => new Response(JSON.stringify({ service: path.split('/').at(-1), enabled: true, available: false, reachable: false,
    allowance: 'unknown', detail: 'Service capacity could not be checked.', checked_at: Date.now() })));
  await render();
  expect(host.querySelectorAll('button[aria-label*="Not reachable"]')).toHaveLength(2);
  await act(async () => host.querySelector('button[aria-label^="Map making"]').focus());
  expect(host.textContent).toContain('Credit balance unavailable to this check.');
});

// Test intent (review round 8, MIXED-INDICATOR): given the visitor's order, a Site key at a shared limit is
// followed by one read of the order's own status. That read must never cost the visitor the health answer
// the indicator already has: if it hangs or fails, the indicator keeps describing the Site's own key.
const orderRoutes = [{ backend: 'openrouter' }, { backend: 'anthropic', key: 'synthetic-own-key', model: 'claude-synthetic' }];
const exhaustedReply = service => ({ service, enabled: true, available: false, reachable: false, allowance: 'unknown', capacity: 'exhausted',
  detail: 'The shared budget ($10.00) has been reached.', checked_at: Date.now() });
it('keeps the health answer when the order\'s status never arrives', async () => {
  vi.useFakeTimers();
  fetch.mockImplementation(path => path === '/api/cloud/map/status' ? new Promise(() => {})
    : Promise.resolve(new Response(JSON.stringify(exhaustedReply(path.split('/').at(-1))))));
  await render({ mapOwnKeyRoutes: orderRoutes });
  expect(host.querySelector('button[aria-label^="Map making"]').getAttribute('aria-label')).toBe('Map making: Checking');
  await act(async () => vi.advanceTimersByTimeAsync(8001));
  expect(host.querySelector('button[aria-label^="Map making"]').getAttribute('aria-label')).toBe('Map making: Not available right now');
  expect(host.querySelector('button[aria-label^="Live transcription"]').getAttribute('aria-label')).toBe('Live transcription: Not available right now');
});
it('says the visitor\'s key will be used only for map making, and only when the order\'s status says so', async () => {
  fetch.mockImplementation(async path => new Response(JSON.stringify(path === '/api/cloud/map/status'
    ? { available: true, shared_budget_available: false, personal: true, audience: 'public', providers: { openrouter: { enabled: true }, anthropic: { enabled: true } } }
    : exhaustedReply(path.split('/').at(-1))), { headers: { 'content-type': 'application/json' } }));
  await render({ mapOwnKeyRoutes: orderRoutes });
  expect(host.querySelector('button[aria-label^="Map making"]').getAttribute('aria-label')).toBe('Map making: Available with your key');
  // Live transcription has no such order: its own limit stands.
  expect(host.querySelector('button[aria-label^="Live transcription"]').getAttribute('aria-label')).toBe('Live transcription: Not available right now');
  expect(fetch.mock.calls.filter(([path]) => path === '/api/cloud/map/status')).toHaveLength(1);
});
it('checks again when the visitor\'s own key is read after the first check, without waiting a minute', async () => {
  fetch.mockImplementation(async path => new Response(JSON.stringify(path === '/api/cloud/map/status'
    ? { available: true, shared_budget_available: false, personal: true, audience: 'public', providers: { openrouter: { enabled: true }, anthropic: { enabled: true } } }
    : exhaustedReply(path.split('/').at(-1))), { headers: { 'content-type': 'application/json' } }));
  const map = () => host.querySelector('button[aria-label^="Map making"]').getAttribute('aria-label');
  await render();
  expect(map()).toBe('Map making: Not available right now');
  await render({ mapOwnKeyRoutes: orderRoutes });
  expect(map()).toBe('Map making: Available with your key');
});
it('does not keep saying the visitor\'s key will be used once the check is out of date', async () => {
  vi.useFakeTimers();
  fetch.mockImplementation(async path => new Response(JSON.stringify(path === '/api/cloud/map/status'
    ? { available: true, shared_budget_available: false, personal: true, audience: 'public', providers: { openrouter: { enabled: true }, anthropic: { enabled: true } } }
    : exhaustedReply(path.split('/').at(-1))), { headers: { 'content-type': 'application/json' } }));
  await render({ mapOwnKeyRoutes: orderRoutes });
  const map = () => host.querySelector('button[aria-label^="Map making"]').getAttribute('aria-label');
  expect(map()).toBe('Map making: Available with your key');
  // A hidden tab is not refreshed, so the check ages.
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  await act(async () => vi.advanceTimersByTimeAsync(180_001));
  expect(map()).toBe('Map making: Check is out of date');
  visibility.mockRestore();
});
// Test intent (review round 9): the same holds when the shared budget is paused instead of used up. The Site's
// key is stopped, the visitor's own key later in the order is not, so "Map making: Paused" would be untrue.
// The sentence must not say a limit was reached, because none was.
it('says the visitor\'s key will be used when shared map making is paused and the order\'s status says so', async () => {
  fetch.mockImplementation(async path => new Response(JSON.stringify(path === '/api/cloud/map/status'
    ? { available: true, shared_budget_available: false, personal: true, audience: 'public', providers: { openrouter: { enabled: true }, anthropic: { enabled: true } } }
    : pausedReply(path.split('/').at(-1))), { headers: { 'content-type': 'application/json' } }));
  await render({ mapOwnKeyRoutes: orderRoutes });
  const map = host.querySelector('button[aria-label^="Map making"]');
  expect(map.getAttribute('aria-label')).toBe('Map making: Available with your key');
  await act(async () => map.focus());
  expect(shown('openrouter')).toBe('Map making: Available with your key Shared map making is paused on this Site. A map request will use your own key, which is also in your provider order.');
  // Live transcription has no such order: its own pause stands.
  expect(host.querySelector('button[aria-label^="Live transcription"]').getAttribute('aria-label')).toBe('Live transcription: Paused');
  expect(fetch.mock.calls.filter(([path]) => path === '/api/cloud/map/status')).toHaveLength(1);
});
it('keeps "Paused" when the order\'s status does not say the visitor\'s key would serve', async () => {
  fetch.mockImplementation(async path => new Response(JSON.stringify(path === '/api/cloud/map/status'
    ? { available: false, shared_budget_available: false, personal: false, audience: 'public', providers: { openrouter: { enabled: true }, anthropic: { enabled: true } } }
    : pausedReply(path.split('/').at(-1))), { headers: { 'content-type': 'application/json' } }));
  await render({ mapOwnKeyRoutes: orderRoutes });
  const map = host.querySelector('button[aria-label^="Map making"]');
  expect(map.getAttribute('aria-label')).toBe('Map making: Paused');
  await act(async () => map.focus());
  expect(shown('openrouter')).toBe('Map making: Paused Shared map making is paused on this Site. You can still record audio.');
});

it('displays M5 Tailnet readiness and live TTFT, latency, token, and cumulative cost telemetry', async () => {
  await render({
    voiceService: 'm5_tailnet',
    personalVoice: true,
    personalInference: true,
    voiceMetrics: { provider: 'm5_tailnet', ttftMs: 1400, lastLatencyMs: 620, words: 42, speakers: 2, wpm: 140, audioSeconds: 18, audioBytes: 245760, costUsd: 0 },
    mapMetrics: { provider: 'openrouter', model: 'anthropic/claude-sonnet-4.5', wordsReady: 42, lastLatencyMs: 2800, tokensPerSec: 65.4, runs: 2, inputTokens: 1200, outputTokens: 450, costUsd: 0.0124, sevenDayCostUsd: 0.045 },
  });
  const voice = host.querySelector('button[aria-label^="Live transcription"]');
  const map = host.querySelector('button[aria-label^="Map making"]');
  expect(voice.getAttribute('aria-label')).toBe('Live transcription: M5 Tailnet selected');
  await act(async () => voice.focus());
  expect(host.textContent).toContain('1.4 s');
  expect(host.textContent).toContain('620 ms');
  expect(host.textContent).toContain('42 · 2 spk');
  expect(host.textContent).toContain('140 wpm');
  expect(host.textContent).toContain('240 KB');
  expect(host.textContent).toContain('$0.00');
  await act(async () => map.focus());
  expect(host.textContent).toContain('anthropic/claude-sonnet-4.5');
  expect(host.textContent).toContain('2.8 s');
  expect(host.textContent).toContain('65.4 tok/s');
  expect(host.textContent).toContain('1,200 in / 450 out');
  expect(host.textContent).toContain('$0.012');
  expect(host.textContent).toContain('$0.045');
});

it('shows the open microphone level on the transcription indicator and says in words when the input is silent', async () => {
  vi.useFakeTimers({ now: 9_000_000 });
  let fill = 0.05;
  vi.stubGlobal('AudioContext', class {
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createAnalyser() { return { getFloatTimeDomainData: samples => samples.fill(fill) }; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
  });
  const micStream = { getAudioTracks: () => [{ label: 'Synthetic Headset Microphone' }] };
  const onMicSilentChange = vi.fn();
  await render({ personalVoice: true, personalInference: true, micStream, onMicSilentChange });
  await act(async () => vi.advanceTimersByTimeAsync(200));
  const voice = host.querySelector('button[aria-label^="Live transcription"]');
  expect(voice.querySelector('[data-testid=mic-level]').firstChild.style.width).not.toBe('0%');
  expect(host.querySelector('button[aria-label^="Map making"] [data-testid=mic-level]')).toBeNull();
  expect(voice.getAttribute('aria-label')).not.toContain('No sound');
  fill = 0;
  await act(async () => vi.advanceTimersByTimeAsync(5200));
  expect(voice.getAttribute('aria-label')).toContain('No sound is reaching the microphone');
  expect(onMicSilentChange).toHaveBeenLastCalledWith(true);
  await act(async () => voice.focus());
  expect(host.textContent).toContain('Input: Synthetic Headset Microphone');
  expect(host.textContent).toContain('No sound is reaching this input');
  await render({ personalVoice: true, personalInference: true, micStream: null, onMicSilentChange });
  expect(host.querySelector('[data-testid=mic-level]')).toBeNull();
  expect(onMicSilentChange).toHaveBeenLastCalledWith(false);
  expect(host.querySelector('button[aria-label^="Live transcription"]').getAttribute('aria-label')).not.toContain('No sound');
});
