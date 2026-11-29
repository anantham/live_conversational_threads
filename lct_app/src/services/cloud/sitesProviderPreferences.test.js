// @vitest-environment jsdom
// Test intent (tests/intent/sites-provider-settings.md, "Live recording provider"):
// - A visitor with nothing saved gets Soniox alone, whether or not an M5 address is stored: a tailnet
//   address is no evidence that this browser can reach the tailnet. A saved order is returned as saved.
// - Live recording uses the first enabled provider that can transcribe live. Only the M5 hands over to
//   Soniox; file-only providers are never chosen; a closed Soniox is skipped.
// - Turning the M5 on puts it first; any other provider joins at the end; neither duplicates an entry.
import { beforeEach, describe, expect, it } from 'vitest';
import { PROVIDER_PREFERENCES_KEY, enableSpeechProvider, liveSpeechPlan, normalizeProviderPreferences, readProviderPreferences, saveProviderPreferences } from './sitesProviderPreferences.js';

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
