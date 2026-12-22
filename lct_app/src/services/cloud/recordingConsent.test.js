// @vitest-environment jsdom
// Test intent (tests/intent/recording-consent-once.md):
// - The destinations of a recording are named exactly: none for audio only, Soniox, the M5 server by its
//   address, and Soniox as well when the M5 may hand over to it.
// - Agreement is remembered per destination in this browser. A recording is covered only when every place
//   its audio may go has been agreed to; agreeing to more never removes what was agreed before.
// - It fails closed: nothing stored, unreadable storage, another wording version or a malformed entry all
//   mean "not agreed", and blocked storage never throws.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Pin the build default so the default M5 address does not depend on a developer's VITE_STT_EDGE_URL.
vi.hoisted(() => { vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions'); });
import { RECORDING_CONSENT_VERSION, hasRecordingConsent, m5ServerOrigin, recordingRecipients, rememberRecordingConsent, talkMapBridgeOrigin } from './recordingConsent.js';

const KEY = 'lct.recording_consent.v1';
const M5 = 'm5_tailnet:https://adityas-macbook-pro.tail4741ad.ts.net:5443';
const OTHER = 'https://other-mac.tail4741ad.ts.net:5443/v1/audio/transcriptions';

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('recordingRecipients', () => {
  it('names every place the audio may go', () => {
    expect(recordingRecipients({ transcribe: false, voiceProvider: 'm5_tailnet', sonioxFallback: true })).toEqual([]);
    expect(recordingRecipients({ transcribe: true, voiceProvider: 'soniox' })).toEqual(['soniox']);
    expect(recordingRecipients({ transcribe: true, voiceProvider: 'm5_tailnet' })).toEqual([M5]);
    expect(recordingRecipients({ transcribe: true, voiceProvider: 'm5_tailnet', sonioxFallback: true })).toEqual([M5, 'soniox:fallback']);
  });

  it('names TalkMap and only its configured meeting diarization server, never Soniox', () => {
    const plan = { transcribe: true, voiceProvider: 'talkmap_mac', talkMapUrl: 'http://127.0.0.1:8789', m5Url: OTHER, talkMapMode: 'meeting', sonioxFallback: true };
    expect(recordingRecipients(plan)).toEqual(['talkmap_mac:http://127.0.0.1:8789', 'm5_tailnet:https://other-mac.tail4741ad.ts.net:5443']);
    expect(recordingRecipients({ ...plan, m5Url: '' })).toEqual(['talkmap_mac:http://127.0.0.1:8789']);
    expect(recordingRecipients({ ...plan, m5Url: '   ' })).toEqual(['talkmap_mac:http://127.0.0.1:8789']);
    expect(recordingRecipients({ ...plan, talkMapMode: 'in_person' })).toEqual(['talkmap_mac:http://127.0.0.1:8789']);
    expect(recordingRecipients({ ...plan, talkMapUrl: 'https://adityas-macbook-pro.tail4741ad.ts.net:5449/', m5Url: '' }))
      .toEqual(['talkmap_mac:https://adityas-macbook-pro.tail4741ad.ts.net:5449']);
    // Empty defaults to loopback; malformed never throws and is named as given.
    expect(talkMapBridgeOrigin('')).toBe('http://127.0.0.1:8789');
    expect(talkMapBridgeOrigin('not a url')).toBe('not a url');
  });

  it('tells one M5 server from another, and treats an empty address as the default server', () => {
    expect(recordingRecipients({ transcribe: true, voiceProvider: 'm5_tailnet', m5Url: OTHER })).toEqual(['m5_tailnet:https://other-mac.tail4741ad.ts.net:5443']);
    expect(m5ServerOrigin('')).toBe('https://adityas-macbook-pro.tail4741ad.ts.net:5443');
    expect(m5ServerOrigin('   ')).toBe(m5ServerOrigin(undefined));
    // An address the live session would refuse is still named as given, never swapped for the default.
    expect(m5ServerOrigin('https://elsewhere.example/v1/audio/transcriptions')).toBe('https://elsewhere.example');
    expect(m5ServerOrigin('not a url')).toBe('not a url');
  });
});

describe('remembered agreement', () => {
  it('covers nothing until something is agreed, then exactly what was agreed', () => {
    expect(hasRecordingConsent([])).toBe(false);
    rememberRecordingConsent([]);
    expect(hasRecordingConsent([])).toBe(true);
    expect(hasRecordingConsent(['soniox'])).toBe(false);
    rememberRecordingConsent([M5]);
    expect(hasRecordingConsent([M5])).toBe(true);
    expect(hasRecordingConsent([M5, 'soniox:fallback'])).toBe(false);
    rememberRecordingConsent(['soniox']);
    expect(hasRecordingConsent([M5, 'soniox'])).toBe(true);
    expect(hasRecordingConsent(['m5_tailnet:https://other-mac.tail4741ad.ts.net:5443'])).toBe(false);
  });

  it('lets agreement to Soniox cover Soniox as a fallback, and not the other way round', () => {
    rememberRecordingConsent([M5, 'soniox:fallback']);
    expect(hasRecordingConsent([M5, 'soniox:fallback'])).toBe(true);
    expect(hasRecordingConsent(['soniox'])).toBe(false);
    localStorage.clear();
    rememberRecordingConsent(['soniox']);
    expect(hasRecordingConsent(['soniox:fallback'])).toBe(true);
    // Soniox alone still says nothing about any M5 server.
    expect(hasRecordingConsent([M5, 'soniox:fallback'])).toBe(false);
  });

  it('stores the version, the destinations and a time, and nothing else', () => {
    rememberRecordingConsent(['soniox']);
    const stored = JSON.parse(localStorage.getItem(KEY));
    expect(Object.keys(stored).sort()).toEqual(['agreedAt', 'recipients', 'version']);
    expect(stored).toMatchObject({ version: RECORDING_CONSENT_VERSION, recipients: ['soniox'] });
    expect(Number.isFinite(stored.agreedAt)).toBe(true);
    expect(localStorage.length).toBe(1);
  });

  it('treats another wording version, a malformed entry and unreadable storage as not agreed', () => {
    for (const value of ['not json', 'null', '[]', JSON.stringify({ version: RECORDING_CONSENT_VERSION }),
      JSON.stringify({ version: RECORDING_CONSENT_VERSION + 1, recipients: ['soniox'] }),
      JSON.stringify({ version: RECORDING_CONSENT_VERSION, recipients: 'soniox' })]) {
      localStorage.setItem(KEY, value);
      expect(hasRecordingConsent([])).toBe(false);
      expect(hasRecordingConsent(['soniox'])).toBe(false);
    }
    // Entries that are not strings are ignored, not matched.
    localStorage.setItem(KEY, JSON.stringify({ version: RECORDING_CONSENT_VERSION, recipients: [{ id: 'soniox' }, 7] }));
    expect(hasRecordingConsent(['soniox'])).toBe(false);
    expect(hasRecordingConsent([])).toBe(true);
  });

  it('never throws when storage is blocked: it just cannot remember', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage blocked'); });
    expect(() => rememberRecordingConsent(['soniox'])).not.toThrow();
    expect(hasRecordingConsent(['soniox'])).toBe(false);
    expect(hasRecordingConsent([])).toBe(false);
  });

  it('starts again from the new agreement when an older wording version was stored', () => {
    localStorage.setItem(KEY, JSON.stringify({ version: RECORDING_CONSENT_VERSION - 1, recipients: ['soniox'] }));
    rememberRecordingConsent([M5]);
    expect(JSON.parse(localStorage.getItem(KEY)).recipients).toEqual([M5]);
    expect(hasRecordingConsent(['soniox'])).toBe(false);
  });
});
