// Test intent: tests/intent/cloud-audio-import.md. Which engines may take an imported file, and why not.
import { describe, expect, it } from 'vitest';
import { coverageNote, engineRefusal, IMPORT_ENGINES, importEngineOrder, lengthText, MAX_IMPORT_SECONDS, noOtherEngine, planImport, plausibleSeconds, refusalText } from './importEngines.js';
import { SPEECH_PROVIDERS } from './sitesProviderPreferences.js';

const MIB = 1024 * 1024, ids = Object.keys(SPEECH_PROVIDERS);
const everyKey = Object.fromEntries(ids.map(id => [id, 'synthetic']));
function* orders(list) { yield []; for (const id of list) for (const rest of orders(list.filter(other => other !== id))) yield [id, ...rest]; }
function* keyrings() { for (let bits = 0; bits < 2 ** ids.length; bits += 1) yield Object.fromEntries(ids.filter((_, i) => bits & (1 << i)).map(id => [id, 'synthetic'])); }

describe('importEngineOrder', () => {
  it('never contains Soniox, in any order with any keys, and never nothing', () => {
    let cases = 0;
    for (const keys of keyrings()) for (const speech of orders(ids)) {
      const engines = importEngineOrder(speech, keys); cases += 1;
      if (engines.includes('soniox') || !engines.length) throw new Error(JSON.stringify({ speech, keys, engines }));
      // Nobody is added beside the engines the person listed, except the M5 when those leave nothing.
      if (!engines.every(id => speech.includes(id)) && engines.join() !== 'm5_tailnet') throw new Error(JSON.stringify({ speech, engines }));
    }
    expect(cases).toBe(326 * 32);
  });
  it('keeps the saved order and leaves out engines without a key', () => {
    expect(importEngineOrder(['openrouter', 'soniox', 'm5_tailnet', 'openai'], everyKey)).toEqual(['openrouter', 'm5_tailnet', 'openai']);
    expect(importEngineOrder(['openrouter', 'soniox', 'm5_tailnet', 'openai'], { openai: 'k' })).toEqual(['m5_tailnet', 'openai']);
  });
  it('is the M5 when nothing else is left', () => {
    for (const speech of [undefined, null, [], ['soniox'], ['unknown'], ['soniox', 'openai', 'gemini']]) expect(importEngineOrder(speech, { soniox: 'k' })).toEqual(['m5_tailnet']);
  });
});

describe('limits', () => {
  it.each(Object.entries(IMPORT_ENGINES))('%s takes its own size and length and not one step more', (id, { maxBytes, maxSeconds }) => {
    expect(engineRefusal(id, { bytes: maxBytes, seconds: maxSeconds })).toBe('');
    expect(engineRefusal(id, { bytes: maxBytes + 1, seconds: 1 })).toContain('takes files up to');
    expect(engineRefusal(id, { bytes: 1, seconds: maxSeconds + 0.5 })).toContain('of audio');
    expect(engineRefusal(id, { bytes: maxBytes, seconds: null })).toBe('');
  });
  it('is 4 hours and 512 MiB on the M5', () => {
    expect(IMPORT_ENGINES.m5_tailnet).toEqual({ maxBytes: 512 * MIB - 65_536, maxSeconds: 14_400 });
    expect(MAX_IMPORT_SECONDS).toBe(14_400);
    expect(Object.fromEntries(Object.entries(IMPORT_ENGINES).map(([id, { maxSeconds }]) => [id, maxSeconds]))).toEqual({ m5_tailnet: 14_400, openai: 1400, gemini: 3600, openrouter: 3600 });
    expect(engineRefusal('m5_tailnet', { bytes: 1, seconds: 14_400.2 })).toBe('takes up to 4 h of audio, and this file is 4 h 1 s long');
  });
  it('writes a length without rounding it down to the limit', () => {
    expect([0, 5, 60, 61, 1400, 3600, 3661, 14_400, 14_400.01].map(lengthText))
      .toEqual(['0 s', '5 s', '1 min', '1 min 1 s', '23 min 20 s', '1 h', '1 h 1 min 1 s', '4 h', '4 h 1 s']);
  });
});

describe('a length that cannot be right', () => {
  it('is unknown, so a file is not refused for it', () => {
    expect(plausibleSeconds(134_218, 5 * MIB)).toBeNull(); // a streamed WAV that reports 37 hours
    for (const value of [0, -1, NaN, Infinity, null, undefined]) expect(plausibleSeconds(value, MIB)).toBeNull();
    expect(plausibleSeconds(14_401, 14_401 * 500)).toBe(14_401);
    expect(plausibleSeconds(14_401, 14_401 * 500 - 1)).toBeNull();
  });
});

describe('what to do instead', () => {
  it('names an engine whose key is already here, and otherwise how to add one', () => {
    expect(noOtherEngine({ gemini: 'k', soniox: 'k' })).toContain('turn on Gemini under Speech-to-text in Settings (the key is already saved here).');
    expect(noOtherEngine({ soniox: 'k', m5_tailnet: 'k', anthropic: 'k' })).toContain('add an OpenAI, Gemini or OpenRouter key under Speech-to-text in Settings and turn that engine on.');
  });
  it('does not suggest the M5 for a file the M5 would refuse too', () => {
    expect(refusalText(planImport(['openai'], { bytes: MIB, seconds: 20_000 }))).toContain('Split the file into shorter parts and import each.');
  });
});

describe('coverageNote', () => {
  const ending = endMs => ({ finalTokens: [{ startMs: 0, endMs }] });
  it('speaks up when a transcript ends well before the file does, and only then', () => {
    expect(coverageNote(ending(1_800_000), 3600)).toContain('The transcript ends at 30 min of 1 h.');
    expect(coverageNote(ending(3_239_000), 3600)).not.toBe('');
    expect(coverageNote(ending(3_241_000), 3600)).toBe('');
    expect(coverageNote(ending(10_000), 69)).toBe(''); // a minute of silence at the end of a short file is ordinary
    expect(coverageNote(ending(1000), null)).toBe('');
    expect(coverageNote({ finalTokens: [{ startMs: 0, endMs: 0 }] }, 3600)).toBe(''); // no times to judge by
  });
});

describe('planImport', () => {
  it('drops the engines that cannot take the file and says why', () => {
    const plan = planImport(['gemini', 'm5_tailnet', 'openai'], { bytes: 30 * MIB, seconds: 3600 });
    expect(plan.engines).toEqual(['m5_tailnet']);
    expect(refusalText(plan)).toBe('Not used for this file: Gemini takes files up to 14 MiB, and this one is 30 MiB. OpenAI takes files up to 25 MB (23.8 MiB), and this one is 30 MiB.');
    expect(refusalText(planImport(['m5_tailnet'], { bytes: 1, seconds: 1 }))).toBe('');
  });
  it('says what to do when no engine can take it', () => {
    expect(refusalText(planImport(['openai'], { bytes: 1, seconds: 3600 })))
      .toBe('No engine in your order can take this file, so it cannot be sent. OpenAI takes up to 23 min 20 s of audio, and this file is 1 h long. Turn on M5 Tailnet STT in Settings (files up to 512 MiB and 4 hours), or split the file into shorter parts.');
    expect(refusalText(planImport(['m5_tailnet'], { bytes: 1, seconds: 14_401 })))
      .toContain('Split the file into shorter parts and import each.');
  });
});
