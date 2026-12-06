// @vitest-environment node
// Test intent: tests/intent/note-to-audio.md. The joiner is stubbed; tests/e2e-sites/note-to-audio.spec.js plays real slices.
import { beforeEach, describe, expect, it, vi } from 'vitest';
const join = vi.fn();
vi.mock('./webmOpusJoin.js', () => ({ joinWebmOpus: (...args) => join(...args) }));
import { playableParts, preparePlayableAudio, savedPart } from './playableAudio.js';

const part = (number, extra) => ({ number, blob: new Blob(['x'.repeat(number)], { type: 'audio/webm' }), mimeType: 'audio/webm;codecs=opus', complete: true, ...extra });
beforeEach(() => { join.mockReset(); });

describe('which audio can be played', () => {
  it('one complete part of any kind, or several complete WebM parts', () => {
    const one = [part(1, { mimeType: 'audio/mp4' })], two = [part(1), part(2, { mimeType: 'Audio/WebM' })];
    expect(playableParts({ segments: one })).toBe(one);
    expect(playableParts({ segments: two })).toBe(two);
    expect(playableParts(part(1))).toHaveLength(1);
  });
  it.each([['nothing', null], ['no parts', { segments: [] }], ['a part still being written', { segments: [part(1), part(2, { complete: false })] }],
    ['an empty part', { segments: [part(1), part(2, { blob: new Blob([]) })] }], ['several parts that are not all WebM', { segments: [part(1), part(2, { mimeType: 'audio/mp4' })] }]])(
    'not %s', (_what, audio) => expect(playableParts(audio)).toBeNull());
  it('asks the bytes for their kind when the part does not say', () => {
    const untyped = [part(1, { mimeType: undefined }), part(2, { mimeType: undefined })];
    expect(playableParts({ segments: untyped })).toBe(untyped);
  });
});

describe('what is stored with a part', () => {
  it('its size, and where it starts when that is known, the very start included', () => {
    expect(savedPart(part(3, { offsetMs: 0 }))).toEqual({ number: 3, mimeType: 'audio/webm;codecs=opus', complete: true, bytes: 3, offsetMs: 0 });
    expect(savedPart(part(3))).toEqual({ number: 3, mimeType: 'audio/webm;codecs=opus', complete: true, bytes: 3 });
    expect(savedPart(part(3, { offsetMs: NaN }))).not.toHaveProperty('offsetMs');
  });
});

describe('from a moment of the transcript to a position in the audio', () => {
  // Three parts of 5 s each; a pause of 10 s after the second.
  const joined = { blob: new Blob(['joined']), ms: 15_000, starts: [0, 5000, 10_000] };
  const placed = [part(1, { offsetMs: 0 }), part(2, { offsetMs: 5020 }), part(3, { offsetMs: 20_000 })];
  it('a single part plays as it is, and nothing is joined', async () => {
    const audio = await preparePlayableAudio([part(1)]);
    expect([audio.toAudio(7), audio.toTranscript(7)]).toEqual([7, 7]);
    expect(join).not.toHaveBeenCalled();
  });
  it.each([[0, 0], [3, 3], [5.02, 5], [8.02, 8], [20, 10], [21.5, 11.5]])('%s s of the transcript is %s s of the audio, and back', async (transcript, audio) => {
    join.mockResolvedValue(joined);
    const playable = await preparePlayableAudio(placed);
    expect(playable.blob).toBe(joined.blob);
    expect(playable.toAudio(transcript)).toBeCloseTo(audio, 6);
    expect(playable.toTranscript(audio)).toBeCloseTo(transcript, 6);
  });
  it.each([[12, 10], [19.9, 10], [999, 15]])('%s s, which nobody recorded, plays from %s s: where the next part starts, or the end', async (transcript, audio) => {
    join.mockResolvedValue(joined);
    expect((await preparePlayableAudio(placed)).toAudio(transcript)).toBe(audio);
  });
  it('a single part that starts later than the transcript, because what came before held no audio', async () => {
    const audio = await preparePlayableAudio([part(1, { offsetMs: 6000 })]);
    expect([audio.toAudio(10), audio.toTranscript(4), audio.toAudio(2)]).toEqual([4, 10, 0]);
    expect(join).not.toHaveBeenCalled();
  });
  it('a single part of unknown place plays as it is', async () => {
    const audio = await preparePlayableAudio([part(1, { offsetMs: null })]);
    expect([audio.toAudio(10), audio.toTranscript(4)]).toEqual([10, 4]);
  });
  it('a moment before the first part plays from its start', async () => {
    join.mockResolvedValue(joined);
    expect((await preparePlayableAudio([part(1, { offsetMs: 2000 }), ...placed.slice(1)])).toAudio(1)).toBe(0);
  });
  it('older M5 slices, saved without their place, run with the transcript', async () => {
    join.mockResolvedValue({ ...joined, starts: [0, 6000, 12_060], ms: 15_000 });
    const audio = await preparePlayableAudio([part(1), part(2), part(3)]);
    expect([audio.toAudio(13), audio.toTranscript(13)]).toEqual([13, 13]);
  });
  it('slices of unknown place do not play when one of them was cut short: what follows it would be early', async () => {
    join.mockResolvedValue({ ...joined, starts: [0, 6000, 12_000], cutShort: true });
    expect(await preparePlayableAudio([part(1), part(2), part(3)])).toBeNull();
    expect((await preparePlayableAudio(placed)).blob).toBe(joined.blob); // the others' places are known
  });
  it.each([['a first stretch', [0, 7001, 12_000]], ['a last stretch', [0, 5000, 7999]]])('older stretches between pauses have no known place: %s longer than a slice', async (_what, starts) => {
    join.mockResolvedValue({ ...joined, starts });
    expect(await preparePlayableAudio([part(1), part(2), part(3)])).toBeNull();
  });
  it.each([['one place is missing', [0, undefined, 20_000]], ['places run backwards', [0, 9000, 8000]]])('places are not used when %s', async (_why, offsets) => {
    join.mockResolvedValue({ ...joined, starts: [0, 9000, 14_000] });
    expect(await preparePlayableAudio(offsets.map((offsetMs, i) => part(i + 1, { offsetMs })))).toBeNull();
  });
  it('parts that cannot be joined are not playable; any other fault is raised', async () => {
    join.mockRejectedValueOnce(Object.assign(new Error('mixed'), { code: 'not_joinable' }));
    expect(await preparePlayableAudio(placed)).toBeNull();
    join.mockRejectedValueOnce(Object.assign(new Error('Stopped.'), { code: 'stopped' }));
    await expect(preparePlayableAudio(placed)).rejects.toThrow('Stopped.');
    expect(await preparePlayableAudio(null)).toBeNull();
  });
  it('passes on the question whether to keep going', async () => {
    join.mockResolvedValue(joined);
    const keepGoing = () => true;
    await preparePlayableAudio(placed, { keepGoing });
    expect(join.mock.calls[0]).toEqual([placed.map(p => p.blob), { keepGoing }]);
  });
});
