// @vitest-environment node
// Test intent (how the browser reads the Site's shared USD budget; synthetic intercepted network only):
// - readiness: a route that uses the visitor's own key stays available when the shared budget is used up;
//   a route that uses the site key does not. A Site that does not report the budget is read as before;
// - a budget refusal is told apart from the attempt limit: it has its own code and says that nothing was
//   sent and no attempt was counted (2026-11-29: every 429 read "another attempt is starting", and the map
//   pipeline retried it 13 times over five minutes);
// - a live-transcription session refused for the budget says so and lets the import go on to the next
//   provider the visitor already agreed to;
// - readiness also says why: the shared budget is named as the reason only when it leaves the order with no
//   route to use, and the Site's acceptance of personal keys travels with it, so a page can say so truthfully;
// - "budget_busy" (the request would fit, but shared requests still in progress hold part of the budget) is
//   not "the budget has been reached": it has its own code and sentence, is never read as a final budget
//   refusal, and lets an import go on to the next provider.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateOrderedRecordingMap, generateRecordingMap, getOrderedMapStatus, getRecordingMapStatus, isSharedBudgetBusy, isSharedBudgetRefusal,
  mapUnavailableReason, sharedBudgetNotice } from './openRouterClient.js';
import { requestTranscriptionSession } from './sonioxSessionClient.js';

const source = { recordingId: 'fixture-budget', startedAt: 1_790_000_000_000, complete: true,
  finalTokens: [{ text: 'Synthetic words.', speaker: 'fixture-speaker', startMs: 0, endMs: 1200 }] };
const response = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const site = { backend: 'openrouter' };
const own = { backend: 'openrouter', key: 'synthetic-own-key', model: 'vendor/own-model' };
const status = extra => ({ available: true, personal: true, audience: 'public',
  providers: { openrouter: { enabled: true, model: 'vendor/site-model', provider: 'approved-provider', fallback_models: [] } }, ...extra });
const signal = () => new AbortController().signal;

beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('map readiness and the shared budget', () => {
  const readiness = async (routes, extra) => {
    fetch.mockResolvedValueOnce(response(status(extra)));
    const { enabled, available } = await getOrderedMapStatus(signal(), routes);
    return { enabled, available };
  };

  it('keeps a visitor\'s own key available when the shared budget is used up', async () => {
    expect(await readiness([own], { shared_budget_available: false })).toEqual({ enabled: true, available: true });
    expect(await readiness([own, site], { shared_budget_available: false })).toEqual({ enabled: true, available: true });
    expect(await readiness([site, own], { shared_budget_available: false })).toEqual({ enabled: true, available: true });
  });

  it('reports site-key routes unavailable when the shared budget is used up', async () => {
    expect(await readiness([site], { shared_budget_available: false })).toEqual({ enabled: true, available: false });
    // Their own key cannot be used on a Site that does not accept personal keys, so only the site route counts.
    expect(await readiness([own, site], { shared_budget_available: false, personal: false })).toEqual({ enabled: true, available: false });
  });

  it('reads a Site that does not report the budget as before', async () => {
    expect(await readiness([site], {})).toEqual({ enabled: true, available: true });
    expect(await readiness([site], { shared_budget_available: true })).toEqual({ enabled: true, available: true });
  });

  it('still requires capacity for every route', async () => {
    expect(await readiness([own], { available: false, shared_budget_available: true })).toEqual({ enabled: true, available: false });
  });

  it('refuses a status whose budget flag is not a yes or a no', async () => {
    fetch.mockResolvedValueOnce(response(status({ shared_budget_available: 'no' })));
    await expect(getOrderedMapStatus(signal(), [site])).rejects.toThrow(/unreadable/);
  });
});

// Test intent: a page that disables its button must be able to say why. The reason is the shared budget only
// when that budget is what leaves the visitor without a route; a route on their own key is not affected by
// it, so with such a route the reason can only be capacity. The personal-key hint needs the Site's own word.
describe('why a set-up order is unavailable', () => {
  const why = async (routes, extra) => {
    fetch.mockResolvedValueOnce(response(status(extra)));
    const value = await getOrderedMapStatus(signal(), routes);
    return { available: value.available, sharedBudget: value.sharedBudget, personal: value.personal, reason: mapUnavailableReason(value) };
  };

  it('names the shared budget when it leaves no route to use', async () => {
    expect(await why([site], { shared_budget_available: false })).toEqual({ available: false, sharedBudget: false, personal: true, reason: 'budget' });
    // Capacity is also gone here; the budget is still a true reason, and the lasting one.
    expect(await why([site], { available: false, shared_budget_available: false })).toMatchObject({ available: false, sharedBudget: false, reason: 'budget' });
    expect(await why([own, site], { shared_budget_available: false, personal: false })).toEqual({ available: false, sharedBudget: false, personal: false, reason: 'budget' });
  });

  it('does not blame the shared budget while a route on the visitor\'s own key is usable', async () => {
    expect(await why([own, site], { available: false, shared_budget_available: false })).toEqual({ available: false, sharedBudget: true, personal: true, reason: 'capacity' });
    expect(await why([site, own], { shared_budget_available: false })).toMatchObject({ available: true, sharedBudget: true, reason: null });
  });

  it('names capacity when the budget is fine or not reported', async () => {
    expect(await why([site], { available: false })).toMatchObject({ available: false, sharedBudget: true, reason: 'capacity' });
    expect(await why([site], { available: false, shared_budget_available: true })).toMatchObject({ sharedBudget: true, reason: 'capacity' });
    expect(await why([site], {})).toMatchObject({ available: true, sharedBudget: true, reason: null });
  });

  it('gives no reason for an order that is not set up', async () => {
    expect(mapUnavailableReason({ enabled: false, available: false, sharedBudget: false })).toBeNull();
    expect(mapUnavailableReason(null)).toBeNull();
  });

  const provider = extra => ({ backend: 'openrouter', enabled: true, available: false, configured: true, schema_ready: true,
    audience: 'public', model: 'vendor/site-model', provider: 'approved-provider', ...extra });

  it('reads the same flag from a provider route\'s own status', async () => {
    fetch.mockResolvedValueOnce(response(provider({ shared_budget_available: false })));
    const refused = await getRecordingMapStatus(signal());
    expect(refused.sharedBudget).toBe(false);
    expect(mapUnavailableReason(refused)).toBe('budget');
    for (const extra of [{}, { shared_budget_available: true }]) {
      fetch.mockResolvedValueOnce(response(provider(extra)));
      const value = await getRecordingMapStatus(signal());
      expect(value.sharedBudget).toBe(true);
      expect(mapUnavailableReason(value)).toBe('capacity');
    }
    fetch.mockResolvedValueOnce(response(provider({ shared_budget_available: 'no' })));
    await expect(getRecordingMapStatus(signal())).rejects.toThrow(/unreadable/);
  });

  it('mentions a personal key only when the Site says it accepts them', () => {
    expect(sharedBudgetNotice({ personal: true })).toMatch(/shared budget.*personal API key in Settings/);
    for (const value of [{ personal: false }, {}, { personal: 'yes' }, null]) {
      expect(sharedBudgetNotice(value)).toMatch(/shared budget/);
      expect(sharedBudgetNotice(value)).not.toMatch(/personal/i);
    }
  });
});

describe('a map request refused for the shared budget', () => {
  it('has its own code and says nothing was sent and no attempt was counted', async () => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code: 'budget_limit', personal_keys: false }, 429));
    const error = await generateOrderedRecordingMap(source, signal(), [site]).catch(value => value);
    expect(error).toMatchObject({ status: 429, code: 'budget_limit' });
    expect(error.message).toMatch(/shared budget/i);
    expect(error.message).toMatch(/no attempt was counted/i);
    expect(error.message).not.toMatch(/another attempt is starting|server text|personal/i);
  });

  it('points to a personal key only when the Site says it accepts them', async () => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code: 'budget_limit', personal_keys: true }, 429));
    const error = await generateRecordingMap(source, signal()).catch(value => value);
    expect(error).toMatchObject({ status: 429, code: 'budget_limit' });
    expect(error.message).toMatch(/personal API key/);
  });

  it.each(['budget_invalid', 'budget_unavailable'])('says shared generation is paused for %s', async code => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code }, 503));
    const error = await generateOrderedRecordingMap(source, signal(), [site]).catch(value => value);
    expect(error).toMatchObject({ status: 503, code });
    expect(error.message).toMatch(/shared budget/i);
    expect(error.message).toMatch(/paused/i);
  });

  it('keeps the attempt-limit text for any other 429', async () => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code: 'limit' }, 429));
    const error = await generateOrderedRecordingMap(source, signal(), [site]).catch(value => value);
    expect(error.status).toBe(429);
    expect(error.code).toBeUndefined();
    expect(error.message).toMatch(/shared generation limit/);
  });
});

// Test intent: a hold by requests still in progress ends within about two minutes, so the browser must
// treat it like an admission refusal (wait and ask again) and must not tell the visitor the budget is used up.
describe('a map request refused while other shared requests hold part of the budget', () => {
  it.each([
    ['the ordered route', () => generateOrderedRecordingMap(source, signal(), [site])],
    ['a provider route', () => generateRecordingMap(source, signal())],
  ])('has its own code and a true sentence on %s', async (_name, call) => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code: 'budget_busy', personal_keys: true }, 429));
    const error = await call().catch(value => value);
    expect(error).toMatchObject({ status: 429, code: 'budget_busy' });
    expect(error.message).toMatch(/in progress/);
    expect(error.message).toMatch(/shared budget/);
    expect(error.message).toMatch(/nothing was sent/i);
    expect(error.message).toMatch(/no attempt was counted/i);
    expect(error.message).toMatch(/try again/i);
    expect(error.message).not.toMatch(/has been reached|paused|server text|another attempt is starting/i);
  });

  it('is not a final budget refusal, and a final one is not busy', async () => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code: 'budget_busy' }, 429));
    const busy = await generateOrderedRecordingMap(source, signal(), [site]).catch(value => value);
    expect(isSharedBudgetRefusal(busy)).toBe(false);
    expect(isSharedBudgetBusy(busy)).toBe(true);
    fetch.mockResolvedValueOnce(response({ error: 'server text', code: 'budget_limit' }, 429));
    const final = await generateOrderedRecordingMap(source, signal(), [site]).catch(value => value);
    expect(isSharedBudgetRefusal(final)).toBe(true);
    expect(isSharedBudgetBusy(final)).toBe(false);
    expect(isSharedBudgetBusy(Object.assign(new Error('limit'), { status: 429 }))).toBe(false);
  });

  it('reads the code only on the status the Worker sends it with', async () => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code: 'budget_busy' }, 503));
    const error = await generateOrderedRecordingMap(source, signal(), [site]).catch(value => value);
    expect(error.status).toBe(503);
    expect(error.code).toBeUndefined();
    expect(isSharedBudgetBusy(error)).toBe(false);
  });
});

describe('a live-transcription session refused for the shared budget', () => {
  it('says the shared budget was reached and lets the import try the next provider', async () => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code: 'budget_limit' }, 429));
    const error = await requestTranscriptionSession({ signal: signal() }).catch(value => value);
    expect(error.canTryNext).toBe(true);
    expect(error.message).toMatch(/shared budget/i);
    expect(error.message).toMatch(/No audio was sent for this attempt\./);
    expect(error.message).not.toMatch(/server text/);
  });

  it.each(['budget_invalid', 'budget_unavailable'])('says shared transcription is paused for %s', async code => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code }, 503));
    const error = await requestTranscriptionSession({ signal: signal() }).catch(value => value);
    expect(error.canTryNext).toBe(true);
    expect(error.message).toMatch(/paused/);
    expect(error.message).toMatch(/No audio was sent for this attempt\./);
  });

  it('says other shared requests hold part of the budget, and lets the import try the next provider', async () => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code: 'budget_busy' }, 429));
    const error = await requestTranscriptionSession({ signal: signal() }).catch(value => value);
    expect(error.canTryNext).toBe(true);
    expect(error.message).toMatch(/in progress/);
    expect(error.message).toMatch(/shared budget/);
    expect(error.message).toMatch(/No audio was sent for this attempt\./);
    expect(error.message).toMatch(/try again/i);
    expect(error.message).not.toMatch(/has been reached|paused|server text/);
  });

  // The Worker sends "budget_busy" with 429 only. The same word on another status is not that refusal, so it
  // gets neither the sentence that promises it will clear nor permission to go on to the next provider.
  it.each([503, 500, 403])('reads "budget_busy" only on the status the Worker sends it with (not %i)', async status => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code: 'budget_busy' }, status));
    const error = await requestTranscriptionSession({ signal: signal() }).catch(value => value);
    expect(error.message).toBe('Recording authorization failed; check shared session limits and provider availability before retrying.');
    expect(error.canTryNext).toBeUndefined();
  });

  it('keeps the general text, and no fallback, for a refusal it does not know', async () => {
    fetch.mockResolvedValueOnce(response({ error: 'server text', code: 'something_new' }, 429));
    const error = await requestTranscriptionSession({ signal: signal() }).catch(value => value);
    expect(error.canTryNext).toBeUndefined();
    expect(error.message).toMatch(/authorization failed/);
  });
});
