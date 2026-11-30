// Test intent: tests/intent/map-view-download-audio.md. Synthetic audio records only; the joiner and the zip have their own tests.
import { beforeEach, describe, expect, it, vi } from 'vitest';
const fixture = vi.hoisted(() => ({ join: null, zip: null }));
vi.mock('./webmOpusJoin.js', () => ({ joinWebmOpus: (...args) => fixture.join(...args) }));
vi.mock('./zipStore.js', () => ({ zipStore: (...args) => fixture.zip(...args) }));
import { prepareRecordingAudio, recordingAudioName, recordingAudioPlan, savedAudioPlan } from './recordingAudioFiles.js';

const part = (number, { size = 4, complete = true, mimeType = 'audio/webm;codecs=opus' } = {}) => ({ number, blob: new Blob([new Uint8Array(size)]), mimeType, complete });
const wav = number => part(number, { mimeType: 'audio/wav' });
const mp3 = (number, complete = true) => part(number, { mimeType: 'audio/mpeg', complete });
const mp4 = number => part(number, { mimeType: 'audio/mp4' });
const saved = (segments, { complete = segments.every(s => s.complete), stage = 'stopped', source, ...recording } = {}) => ({ id: 'c1', stage, recording: { id: 'c1', source, ...recording }, audio: { segments, complete } });
beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  fixture.join = vi.fn(async () => ({ blob: new Blob(['joined']), ms: 60, cutShort: false }));
  fixture.zip = vi.fn(async () => new Blob(['zip']));
});

describe('recordingAudioName', () => {
  it('numbers several parts so that names sort in order', () => {
    expect(recordingAudioName('c1', 'audio/webm;codecs=opus', 0, 1)).toBe('recording-c1.webm');
    expect([0, 1].map(i => recordingAudioName('c1', 'audio/webm', i, 2))).toEqual(['recording-c1-part-1.webm', 'recording-c1-part-2.webm']);
    const names = Array.from({ length: 120 }, (_, i) => recordingAudioName('c1', 'audio/mp4', i, 120));
    expect(names[0]).toBe('recording-c1-part-001.m4a'); expect([...names].sort()).toEqual(names);
  });
  it.each([['audio/mpeg', 'mp3'], ['audio/mp3', 'mp3'], ['audio/wav', 'wav'], ['audio/x-wav', 'wav'], ['audio/mp4', 'm4a'], ['Audio/X-M4A; codecs=mp4a', 'm4a'], ['audio/ogg;codecs=opus', 'ogg'], ['audio/webm', 'webm'], ['', 'webm'], [undefined, 'webm']])('uses the extension for %s', (mimeType, suffix) => {
    expect(recordingAudioName('c1', mimeType, 0, 1)).toBe(`recording-c1.${suffix}`);
  });
});

describe('recordingAudioPlan', () => {
  it.each([
    ['one part of any kind as it is', [mp4(1)], 'file', 'recording-c1.m4a', 1],
    ['one MP3 (an imported file) under the plain name', [mp3(1)], 'file', 'recording-c1.mp3', 1],
    ['several WebM parts as one recording', [part(1), part(2), part(9)], 'joined', 'recording-c1.webm', 3],
    ['parts of another format as one zip', [mp4(1), mp4(2)], 'zip', 'recording-c1.zip', 2],
    ['a mix with WebM as one zip', [part(1), mp4(2)], 'zip', 'recording-c1.zip', 2],
    ["a meeting's pieces as one zip until its MP3 is here", [wav(1), wav(2)], 'zip', 'recording-c1.zip', 2],
    ['a meeting with its MP3 as the MP3 alone', [wav(1), wav(2), mp3(1000)], 'file', 'recording-c1.mp3', 1],
    ['two MP3s as one zip', [mp3(1), mp3(2)], 'zip', 'recording-c1.zip', 2],
    ['an MP3 beside something other than WAV as one zip', [part(1), mp3(1000)], 'zip', 'recording-c1.zip', 2],
  ])('%s', (_, segments, kind, name, count) => {
    const plan = recordingAudioPlan('c1', segments);
    expect([plan.kind, plan.name, plan.parts.length]).toEqual([kind, name, count]);
  });
  it('leaves out empty parts and is null without audio', () => {
    expect(recordingAudioPlan('c1', [part(1, { size: 0 }), part(2)])).toMatchObject({ kind: 'file', name: 'recording-c1.webm' });
    for (const none of [null, undefined, [], [part(1, { size: 0 })], [null]]) expect(recordingAudioPlan('c1', none)).toBeNull();
  });
});

describe('savedAudioPlan: what is partial', () => {
  it.each([['stopped', false], ['paused', true], ['recording', true], ['finalizing', true], ['cancelled', true], ['error', true], [undefined, true]])('a recording last saved as %s with every stored part complete: %s', (stage, partial) => {
    expect(savedAudioPlan(saved([part(1), part(2)], { stage: stage ?? '' })).partial).toBe(partial);
  });
  it.each([
    ['a part cut short', saved([part(1), part(2, { complete: false })]), true],
    ['a listed part missing', saved([part(1)], { complete: false }), true],
    ['an imported file while the map is made', saved([mp4(1)], { stage: 'mapping', source: 'audio-import', originalOnDevice: true }), false],
    ['an imported file from before originalOnDevice', saved([mp4(1)], { stage: 'cancelled', source: 'audio-import' }), false],
    ['a recording named neither imported nor stopped', saved([mp4(1)], { stage: 'mapping', source: 'something-else' }), true],
    ['an imported WAV', saved([wav(1)], { stage: 'error', source: 'audio-import' }), false],
    ['an imported file cut short', saved([mp3(1, false)], { source: 'audio-import' }), true],
    ['one piece of a meeting marked stopped before its MP3', saved([wav(1)]), true],
    ['several pieces of a meeting marked stopped', saved([wav(1), wav(2)]), true],
    ['a meeting with its MP3', saved([wav(1), mp3(1000)], { stage: 'stopped' }), false],
    ['a meeting with its MP3 although a piece was lost', saved([wav(1), mp3(1000)], { complete: false, stage: 'recording' }), false],
    ['a meeting whose MP3 is cut short', saved([wav(1), mp3(1000, false)]), true],
  ])('%s', (_, value, partial) => { expect(savedAudioPlan(value).partial).toBe(partial); });
  it('is null without audio', () => {
    for (const value of [null, undefined, saved([]), { id: 'c1', stage: 'stopped', recording: {}, audio: null }]) expect(savedAudioPlan(value)).toBeNull();
  });
});

describe('prepareRecordingAudio', () => {
  const plan = segments => recordingAudioPlan('c1', segments), keepGoing = () => true;
  it('gives one part as it is, unread', async () => {
    const only = mp4(1);
    expect(await prepareRecordingAudio(plan([only]), { keepGoing })).toEqual({ blob: only.blob, name: 'recording-c1.m4a', zipped: false, notice: '' });
    expect(fixture.join).not.toHaveBeenCalled(); expect(fixture.zip).not.toHaveBeenCalled();
  });
  it('joins WebM parts in order under the plain name', async () => {
    const parts = [part(1), part(2)];
    expect(await prepareRecordingAudio(plan(parts), { keepGoing })).toMatchObject({ name: 'recording-c1.webm', zipped: false, notice: '' });
    expect(fixture.join).toHaveBeenCalledWith(parts.map(p => p.blob), { keepGoing }); expect(fixture.zip).not.toHaveBeenCalled();
  });
  it('says when a part was cut short', async () => {
    fixture.join.mockResolvedValue({ blob: new Blob(['j']), cutShort: true });
    expect((await prepareRecordingAudio(plan([part(1), part(2)]))).notice).toContain('cut short');
  });
  it('zips parts of another format, every one, with names that sort', async () => {
    const parts = [mp4(1), part(2)];
    expect(await prepareRecordingAudio(plan(parts), { keepGoing })).toMatchObject({ name: 'recording-c1.zip', zipped: true, notice: '' });
    expect(fixture.zip).toHaveBeenCalledWith([{ blob: parts[0].blob, name: 'recording-c1-part-1.m4a' }, { blob: parts[1].blob, name: 'recording-c1-part-2.webm' }], { keepGoing });
    expect(fixture.join).not.toHaveBeenCalled();
  });
  it('falls back to a zip of every part, and says why, when they cannot be joined', async () => {
    fixture.join.mockRejectedValue(Object.assign(new Error('damaged'), { code: 'not_joinable' }));
    const result = await prepareRecordingAudio(plan([part(1), part(2)]));
    expect(result).toMatchObject({ name: 'recording-c1.zip', zipped: true }); expect(result.notice).toContain('one zip file');
    expect(fixture.zip.mock.calls[0][0].map(f => f.name)).toEqual(['recording-c1-part-1.webm', 'recording-c1-part-2.webm']);
  });
  it.each(['stopped', undefined])('does not turn another failure (%s) into a zip', async code => {
    fixture.join.mockRejectedValue(Object.assign(new Error('no'), { code }));
    await expect(prepareRecordingAudio(plan([part(1), part(2)]))).rejects.toThrow('no'); expect(fixture.zip).not.toHaveBeenCalled();
  });
});
