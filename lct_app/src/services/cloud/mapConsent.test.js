// @vitest-environment jsdom
// Test intent: tests/intent/map-words-permission.md
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
let consent;
beforeEach(async () => { localStorage.clear(); vi.resetModules(); consent = await import('./mapConsent.js'); });
afterEach(() => vi.restoreAllMocks());

const A = { backend: 'anthropic', key: 'k1', model: 'm' }, G = { backend: 'gemini', key: 'k2', model: 'm' };
it('is unanswered at first, and an answer is remembered after a reload', async () => {
  const to = consent.mapRecipients([A]);
  expect(consent.readMapConsent(to)).toBeNull();
  for (const yes of [true, false]) {
    consent.rememberMapConsent(to, yes); vi.resetModules();
    expect((await import('./mapConsent.js')).readMapConsent(to)).toBe(yes);
  }
});
it('is asked again when the recipients change, in either direction, and not for another order or model of the same ones', () => {
  const { mapRecipients, readMapConsent, rememberMapConsent } = consent;
  rememberMapConsent(mapRecipients([A, G]), true);
  expect(readMapConsent(mapRecipients([G, { ...A, model: 'other' }]))).toBe(true);
  expect(readMapConsent(mapRecipients([A]))).toBeNull();
  expect(readMapConsent(mapRecipients([A, G, { backend: 'openrouter', key: 'k', provider: 'x' }]))).toBeNull();
});
it('the model provider behind OpenRouter is a recipient', () => {
  const { mapRecipients } = consent, via = provider => mapRecipients([{ backend: 'openrouter', key: 'k', provider }]);
  expect(via('first')).not.toEqual(via('second'));
  expect(mapRecipients(null)).toEqual([]);
});
it('keeps one answer apart from another, and stores no key', () => {
  const { mapRecipients, readMapConsent, rememberMapConsent } = consent;
  rememberMapConsent(mapRecipients([A]), true); rememberMapConsent(mapRecipients([G]), false);
  expect([readMapConsent(mapRecipients([A])), readMapConsent(mapRecipients([G]))]).toEqual([true, false]);
  expect(JSON.stringify({ ...localStorage })).not.toMatch(/k1|k2/);
});
it.each([['another wording', '{"version":0,"answers":{"[\\"anthropic\\"]":{"yes":true}}}'], ['nonsense', '{{{'], ['no answers', '{"version":1}'], ['another type', '{"version":1,"answers":{"[\\"anthropic\\"]":{"yes":"true"}}}']])('%s is no answer', (_, stored) => {
  localStorage.setItem('lct.map_consent.v1', stored);
  expect(consent.readMapConsent(['anthropic'])).toBeNull();
});
it('with storage blocked the answer holds for this page', () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  expect(consent.readMapConsent(['gemini'])).toBeNull();
  consent.rememberMapConsent(['gemini'], true); expect(consent.readMapConsent(['gemini'])).toBe(true);
});
it('when storage can be read but no longer written, the newest answer holds for this page', () => {
  consent.rememberMapConsent(['gemini'], true);
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('full'); });
  consent.rememberMapConsent(['gemini'], false); expect(consent.readMapConsent(['gemini'])).toBe(false);
});
it('names the model provider behind OpenRouter', () => {
  const providers = { openrouter: { recipient: 'OpenRouter and the selected model provider' }, anthropic: { recipient: 'Anthropic (Claude)' } };
  const names = routes => consent.mapRecipientNames(routes, providers);
  expect(names([A, { backend: 'openrouter', provider: 'x' }, A])).toBe('Anthropic (Claude), OpenRouter, which passes them on to x');
  expect(names([{ backend: 'openrouter' }])).toBe('OpenRouter and the selected model provider');
});
it('no recipients, no answer', () => { consent.rememberMapConsent([], true); expect(consent.readMapConsent([])).toBeNull(); expect(localStorage.length).toBe(0); });
it('a Site key anywhere in the order is not "own keys only"', () => {
  expect([consent.ownKeysOnly([A, G]), consent.ownKeysOnly([A, { backend: 'openrouter' }]), consent.ownKeysOnly([]), consent.ownKeysOnly(null)]).toEqual([true, false, false, false]);
});
