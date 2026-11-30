// @vitest-environment jsdom
// Test intent (tests/intent/sites-provider-settings.md, "Live recording provider"):
// - A visitor with nothing saved has Soniox alone on disk, whether or not an M5 address is stored: a tailnet
//   address is no evidence that this browser can reach the tailnet. A saved order is returned as saved.
// - An order nobody chose is told apart from a chosen one. Every save used to write an order, and ticking the M5
//   put it last, so a saved order with Soniox first is not a choice unless it says so; any other saved order is.
//   What the default resolved to on one device never becomes the saved order.
// - The default is the M5, then the saved order, on a device its server answers, and the saved order elsewhere. A chosen
//   order is used as chosen on every device.
// - Live recording uses the first enabled provider that can transcribe live. Only the M5 hands over to
//   Soniox; file-only providers are never chosen; a closed Soniox is skipped.
// - Turning the M5 on puts it first; any other provider joins at the end; neither duplicates an entry.
import { beforeEach, describe, expect, it } from 'vitest';
import { PROVIDER_PREFERENCES_KEY, enableSpeechProvider, liveSpeechPlan, normalizeProviderPreferences, readProviderPreferences, resolveSpeechOrder, saveProviderPreferences } from './sitesProviderPreferences.js';

const M5_URL = 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions';
beforeEach(() => localStorage.clear());

describe('speech order', () => {
  it('defaults to Soniox alone with and without an M5 address', () => {
    expect(readProviderPreferences().speech).toEqual(['soniox']);
    expect(normalizeProviderPreferences({ m5TailnetUrl: M5_URL }).speech).toEqual(['soniox']);
    expect(normalizeProviderPreferences({ speech: [], m5TailnetUrl: M5_URL }).speech).toEqual(['soniox']);
    expect(normalizeProviderPreferences({ speech: ['unknown'] }).speech).toEqual(['soniox']);
  });

  it('returns a saved order as saved, wherever the M5 sits in it', () => {
    for (const speech of [['soniox', 'm5_tailnet'], ['m5_tailnet', 'soniox'], ['openai', 'soniox'], ['m5_tailnet'], ['gemini', 'm5_tailnet', 'soniox', 'openai']]) {
      saveProviderPreferences({ speech, m5TailnetUrl: M5_URL });
      expect(readProviderPreferences().speech).toEqual(speech);
      expect(JSON.parse(localStorage.getItem(PROVIDER_PREFERENCES_KEY)).speech).toEqual(speech);
    }
  });
});

describe('the default order', () => {
  const stored = value => { localStorage.setItem(PROVIDER_PREFERENCES_KEY, JSON.stringify(value)); return readProviderPreferences(); };
  // What a build before 2026-11-30 wrote for someone who only picked a map model.
  const legacy = { speech: ['soniox'], map: ['anthropic'], mapChain: [{ backend: 'anthropic', model: 'claude-test' }], models: {}, openrouterProvider: '', m5TailnetUrl: '', guidance: '' };

  it('applies to a fresh browser and to a saved Soniox alone that nobody chose', () => {
    for (const value of [undefined, legacy, { ...legacy, m5TailnetUrl: M5_URL }, { ...legacy, speech: [] }, { ...legacy, speech: ['unknown'] }, { ...legacy, speech: ['unknown'], speechChosen: true }]) {
      const preferences = value ? stored(value) : readProviderPreferences();
      expect(preferences.speechChosen).toBe(false);
      expect(resolveSpeechOrder(preferences, true)).toEqual(['m5_tailnet', 'soniox']);
      expect(resolveSpeechOrder(preferences, false)).toEqual(['soniox']);
    }
  });

  it('never replaces a chosen order, including Soniox alone chosen after the M5 was switched off', () => {
    for (const value of [{ ...legacy, speechChosen: true }, { ...legacy, speech: ['soniox', 'm5_tailnet'], speechChosen: true }, { ...legacy, speech: ['openai', 'soniox'] },
      { ...legacy, speech: ['m5_tailnet'] }, { ...legacy, speech: ['openai'], speechChosen: false }]) {
      const preferences = stored(value);
      expect(preferences.speechChosen).toBe(true);
      expect(resolveSpeechOrder(preferences, true)).toEqual(value.speech);
      expect(resolveSpeechOrder(preferences, false)).toEqual(value.speech);
      saveProviderPreferences(preferences);
      expect(readProviderPreferences()).toEqual(preferences);
    }
  });

  it.each([
    [['soniox', 'm5_tailnet'], ['m5_tailnet', 'soniox']],
    [['soniox', 'openai'], ['m5_tailnet', 'soniox', 'openai']],
    [['soniox', 'gemini', 'm5_tailnet', 'openai'], ['m5_tailnet', 'soniox', 'gemini', 'openai']],
  ])('puts the M5 before an older order with Soniox first, and keeps the rest of it: %j', (speech, onTailnet) => {
    const preferences = stored({ ...legacy, speech });
    expect(preferences.speechChosen).toBe(false);
    expect(resolveSpeechOrder(preferences, true)).toEqual(onTailnet);
    expect(resolveSpeechOrder(preferences, false)).toEqual(speech);
    saveProviderPreferences({ ...preferences, guidance: 'synthetic' });
    expect(readProviderPreferences()).toMatchObject({ speech, speechChosen: false });
  });

  it('is never saved as the order it resolved to', () => {
    const preferences = stored(legacy);
    saveProviderPreferences({ ...preferences, guidance: 'synthetic' });
    expect(readProviderPreferences()).toMatchObject({ speech: ['soniox'], speechChosen: false, guidance: 'synthetic' });
  });
});

describe('liveSpeechPlan', () => {
  it('uses the first enabled provider that can transcribe live', () => {
    expect(liveSpeechPlan(['soniox'])).toEqual({ provider: 'soniox', sonioxFallback: false, m5WhenSonioxClosed: false });
    expect(liveSpeechPlan(['m5_tailnet'])).toEqual({ provider: 'm5_tailnet', sonioxFallback: false, m5WhenSonioxClosed: false });
    expect(liveSpeechPlan(['m5_tailnet', 'soniox'])).toEqual({ provider: 'm5_tailnet', sonioxFallback: true, m5WhenSonioxClosed: false });
    expect(liveSpeechPlan(['soniox', 'm5_tailnet'])).toEqual({ provider: 'soniox', sonioxFallback: false, m5WhenSonioxClosed: true });
  });

  it('never chooses a provider that only takes audio files', () => {
    expect(liveSpeechPlan(['openai', 'gemini']).provider).toBeNull();
    expect(liveSpeechPlan(['openai', 'm5_tailnet', 'gemini', 'soniox'])).toMatchObject({ provider: 'm5_tailnet', sonioxFallback: true });
    expect(liveSpeechPlan(['gemini', 'soniox', 'openai']).provider).toBe('soniox');
    expect(liveSpeechPlan(undefined).provider).toBeNull();
  });

  it('skips Soniox while it is switched off or at its limit, and offers no fallback to it', () => {
    expect(liveSpeechPlan(['soniox', 'm5_tailnet'], { sonioxAvailable: false })).toMatchObject({ provider: 'm5_tailnet', sonioxFallback: false });
    expect(liveSpeechPlan(['m5_tailnet', 'soniox'], { sonioxAvailable: false })).toMatchObject({ provider: 'm5_tailnet', sonioxFallback: false });
    expect(liveSpeechPlan(['soniox'], { sonioxAvailable: false }).provider).toBeNull();
  });
});

describe('enableSpeechProvider', () => {
  it('puts the M5 first and every other provider last', () => {
    expect(enableSpeechProvider(['soniox'], 'm5_tailnet')).toEqual(['m5_tailnet', 'soniox']);
    expect(enableSpeechProvider(['soniox', 'openai'], 'm5_tailnet')).toEqual(['m5_tailnet', 'soniox', 'openai']);
    expect(enableSpeechProvider(['m5_tailnet'], 'soniox')).toEqual(['m5_tailnet', 'soniox']);
    expect(enableSpeechProvider(['soniox'], 'gemini')).toEqual(['soniox', 'gemini']);
  });

  it('does not duplicate a provider that is already enabled', () => {
    expect(enableSpeechProvider(['soniox', 'm5_tailnet'], 'm5_tailnet')).toEqual(['m5_tailnet', 'soniox']);
    expect(enableSpeechProvider(['soniox', 'openai'], 'soniox')).toEqual(['openai', 'soniox']);
  });
});
