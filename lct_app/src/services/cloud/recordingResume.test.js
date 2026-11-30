// Test intent: tests/intent/pause-and-resume.md. Synthetic records only.
import { describe, expect, it } from 'vitest';
import { clock, partsWithoutWords, savedRecording } from './recordingResume.js';

const part = (number, extra = {}) => ({ number, blob: new Blob([`part ${number}`]), mimeType: 'audio/webm;codecs=opus', complete: true, chunks: 6, ...extra });
const info = (extra = {}) => ({ v: 1, provider: 'm5_tailnet', elapsedMs: 14_000, segment: 3, base: 0, gaps: 0, pending: [], speakers: { sessionId: 's', epochs: ['e1'] }, ...extra });
const value = (extra = {}) => {
  const parts = extra.parts || [part(1), part(2), part(3)];
  return { id: 'c', stage: 'paused', recording: { id: 'c', startedAt: 1, transcribe: true, recipients: ['m5_tailnet:https://a.ts.net'] }, transcript: { finalText: 'One.', finalTokens: [{ text: 'One.', speaker: '1', startMs: 0, endMs: 2000 }], partialTokens: [], partialText: '' },
    segments: parts.map(({ number }) => ({ number })), audio: parts.length ? { segments: parts, complete: true } : null, resume: info(), ...extra };
};

describe('what can go on', () => {
  it('reads everything a resume needs', () => {
    const saved = savedRecording(value({ resume: info({ pending: [{ number: 3, offsetMs: 12_000 }], gaps: 2, base: 1 }), mapAttempts: 4 }));
    expect(saved).toMatchObject({ provider: 'm5_tailnet', elapsedMs: 14_000, segment: 3, base: 1, gaps: 2, pending: [{ number: 3, offsetMs: 12_000 }],
      speakers: { sessionId: 's', epochs: ['e1'] }, recipients: ['m5_tailnet:https://a.ts.net'], mapAttempts: 4, interrupted: false, known: true, tailMs: 0 });
    expect(saved.segments.map(s => s.number)).toEqual([1, 2, 3]);
    expect(saved.transcript.finalTokens).toHaveLength(1);
  });
  it.each([
    ['nothing', null], ['a finished recording', value({ stage: 'stopped' })], ['an imported file', value({ recording: { id: 'c', source: 'audio-import' } })],
    ['a YouTube transcript', value({ recording: { id: 'c', source: 'youtube-import' } })], ['no audio', value({ parts: [] })],
    ['a meeting (WAV pieces)', value({ parts: [part(1, { mimeType: 'audio/wav' })], resume: undefined })],
    ['a meeting with its MP3', value({ parts: [part(1), part(1000, { mimeType: 'audio/mpeg' })], resume: undefined })],
    ['a meeting in WebM pieces', value({ segments: [{ number: 1, chunkId: 'x' }], resume: undefined })],
    ['a part without a type', value({ parts: [part(1, { mimeType: '' })] })],
  ])('is null for %s', (_, item) => { expect(savedRecording(item)).toBeNull(); });
  it.each(['audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4', 'Audio/MP4;codecs=mp4a'])('accepts a microphone recorder\'s %s', mimeType => { expect(savedRecording(value({ parts: [part(1, { mimeType })] }))).not.toBeNull(); });
  it.each([['paused', false], ['recording', true], ['finalizing', true], ['cancelled', true], ['error', true]])('stage %s: interrupted=%s', (stage, interrupted) => { expect(savedRecording(value({ stage })).interrupted).toBe(interrupted); });
});

describe('the next part number', () => {
  it.each([
    ['what was begun but never stored', info({ segment: 7 }), [part(1), part(2)], undefined, 7],
    ['what is stored but was never reported', info({ segment: 1 }), [part(1), part(5)], undefined, 5],
    ['what the record lists although its audio is gone', info({ segment: 1 }), [part(1)], [{ number: 1 }, { number: 9 }], 9],
    ['what is stored, without a report', undefined, [part(1), part(4)], undefined, 4],
  ])('follows %s', (_, resume, parts, segments, highest) => {
    expect(savedRecording(value({ resume, parts, ...(segments ? { segments } : {}) })).segment).toBe(highest);
  });
});

describe('time', () => {
  it('is never less than the words reach', () => {
    expect(savedRecording(value({ resume: info({ elapsedMs: 500 }) })).elapsedMs).toBe(2000);
  });
  it('without a report is estimated from what is stored: six seconds a slice, a quarter second a chunk', () => {
    expect(savedRecording(value({ resume: undefined, parts: [part(1, { chunks: 1 }), part(2, { chunks: 1 })] })).elapsedMs).toBe(12_000);
    expect(savedRecording(value({ resume: undefined, parts: [part(1, { chunks: 40 })] })).elapsedMs).toBe(10_000);
  });
  it('says how far the audio goes on after the last word, for an engine that cannot be given it', () => {
    expect(savedRecording(value({ resume: info({ provider: 'soniox' }) })).tailMs).toBe(12_000);
    expect(savedRecording(value({ resume: info({ provider: 'soniox' }), recording: { id: 'c', transcribe: false } })).tailMs).toBe(0);
    expect(savedRecording(value({ resume: undefined })).tailMs).toBeGreaterThan(0);
  });
  it.each([[0, '0:00'], [9_999, '0:09'], [61_000, '1:01'], [3_661_000, '1:01:01']])('%d ms is shown as %s', (ms, text) => { expect(clock(ms)).toBe(text); });
});

describe('time that counts against the other engine\'s limit', () => {
  it.each([
    ['as reported', info({ countedMs: 4000 }), 4000], ['none for an M5 recording that did not report it', info(), 0],
    ['all of it for the other engine', info({ provider: 'soniox' }), 14_000], ['all of it when nothing was reported', undefined, 4500],
  ])('%s', (_, resume, counted) => { expect(savedRecording(value({ resume })).countedMs).toBe(counted); });
});

it('counts the parts without words of a finished recording', () => {
  expect(partsWithoutWords(value({ resume: info({ gaps: 2, pending: [{ number: 1, offsetMs: 0 }, { number: 9, offsetMs: 0 }] }) }))).toBe(3); // part 9 was begun and holds nothing
  for (const none of [null, value({ resume: undefined }), value()]) expect(partsWithoutWords(none)).toBe(0);
});

describe('what is missing', () => {
  it('lists only parts whose audio is here, also when another engine recorded last', () => {
    const pending = [{ number: 3, offsetMs: 12_000 }, { number: 4, offsetMs: 18_000 }];
    expect(savedRecording(value({ resume: info({ pending }) })).pending).toEqual([{ number: 3, offsetMs: 12_000 }]);
    expect(savedRecording(value({ resume: info({ provider: 'soniox', pending }) })).pending).toEqual([{ number: 3, offsetMs: 12_000 }]);
  });
  it('keeps words that were never confirmed', () => {
    const saved = savedRecording(value({ transcript: { finalText: 'One.', finalTokens: [{ text: 'One.', endMs: 1 }], partialTokens: [{ text: ' Two', endMs: 900 }], partialText: ' Two' } }));
    expect(saved.transcript).toMatchObject({ finalText: 'One. Two', partialText: '', partialTokens: [] });
    expect(saved.transcript.finalTokens.map(t => t.text)).toEqual(['One.', ' Two']);
  });
  it('without a report, no word may be moved or rewritten', () => { expect(savedRecording(value({ resume: undefined })).base).toBe(1); });
  it('only an M5 session\'s own words may be moved: another engine\'s stay, confirmed or not', () => {
    const transcript = { finalText: 'Hello ', finalTokens: [{ text: 'Hello ' }], partialTokens: [{ text: 'un' }, { text: 'believ' }, { text: 'able' }], partialText: 'unbelievable' };
    expect(savedRecording(value({ transcript, resume: info({ provider: 'soniox', base: 1 }) }))).toMatchObject({ base: 4, transcript: { finalText: 'Hello unbelievable' } });
    expect(savedRecording(value({ transcript, resume: info({ base: 1 }) })).base).toBe(1);
  });
  it('a base beyond the words is cut to them', () => { expect(savedRecording(value({ resume: info({ base: 99 }) })).base).toBe(1); });
});

it('a damaged report is read as far as it makes sense, and never as a claim', () => {
  const saved = savedRecording(value({ resume: { v: 1, provider: 'other', elapsedMs: 'x', segment: -3, base: null, gaps: NaN, pending: [{ number: 'a' }, { number: 2, offsetMs: -5 }, null], speakers: { sessionId: 4, epochs: 'x' } } }));
  expect(saved).toMatchObject({ provider: null, segment: 3, gaps: 0, base: 1, pending: [{ number: 2, offsetMs: 0 }], speakers: null });
  expect(savedRecording(value({ resume: info({ v: 2 }) })).known).toBe(false);
  expect(savedRecording(value({ recording: { id: 'c', recipients: 'x' } })).recipients).toBeNull();
  expect(savedRecording(value({ recording: { id: 'c', recipients: ['a', 3] } })).recipients).toEqual(['a']);
  expect(savedRecording(value({ resume: info({ pending: [{ number: 2, offsetMs: -5 }] }) })).pending).toEqual([{ number: 2, offsetMs: 0 }]);
  for (const [recordedMs, read] of [[300, 300], [-1, 0], ['x', undefined], [null, undefined]]) expect(savedRecording(value({ resume: info({ pending: [{ number: 2, offsetMs: 0, recordedMs }] }) })).pending[0].recordedMs).toBe(read);
});
