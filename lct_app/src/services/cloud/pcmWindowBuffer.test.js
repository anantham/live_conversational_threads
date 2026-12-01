// @vitest-environment node
import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { PcmWindowBuffer, reconcileWindowPassages } from './pcmWindowBuffer.js';

const samples = (seconds, rate = 16000, level = 0.2) => new Float32Array(seconds * rate).fill(level);
const turn = (startMs, endMs, text, speaker = '1') => ({ startMs, endMs, text, speaker });
const windowOf = (startMs, cutoffMs, ...tokens) => ({ startMs, cutoffMs, tokens });

describe('PCM windows', () => {
  it('writes playable standalone 16-bit mono WAV, overlaps by a second, and skips silence without moving the clock', async () => {
    const buffer = new PcmWindowBuffer();
    const [first] = buffer.push(samples(7));
    expect(first).toMatchObject({ startMs: 0, endMs: 7000, cutoffMs: 6000 });
    const bytes = await first.blob.arrayBuffer();
    const wav = new DataView(bytes);
    expect(Buffer.from(bytes, 0, 12).toString('ascii')).toMatch(/^RIFF....WAVE$/s);
    expect(wav.getUint16(20, true)).toBe(1);
    expect(wav.getUint16(22, true)).toBe(1);
    expect(wav.getUint32(24, true)).toBe(16000);
    expect(wav.getUint16(34, true)).toBe(16);
    expect(wav.getUint32(40, true)).toBe(7 * 16000 * 2);
    expect(wav.getInt16(44, true)).toBeGreaterThan(0);
    expect(buffer.push(samples(6, 16000, 0))[0]).toMatchObject({ startMs: 6000, endMs: 13000, cutoffMs: 12000, blob: expect.any(Blob) });
    expect(buffer.push(samples(6, 16000, 0))[0]).toEqual({ startMs: 12000, endMs: 19000, cutoffMs: 18000, blob: null });
    expect(buffer.flush()).toBeNull();
  });

  it('keeps its sample clock through uneven 44.1 kHz callbacks and flushes only when there is new audio', () => {
    const buffer = new PcmWindowBuffer({ sourceRate: 44100 });
    const input = samples(13, 44100);
    const windows = [];
    for (let offset = 0; offset < input.length; offset += 1024) windows.push(...buffer.push(input.subarray(offset, offset + 1024)));
    expect(windows.map(w => [w.startMs, w.endMs])).toEqual([[0, 7000], [6000, 13000]]);
    expect(buffer.flush()).toBeNull();
    buffer.push(samples(0.25, 44100));
    expect(buffer.flush()).toMatchObject({ startMs: 12000, endMs: 13250, cutoffMs: 13250 });
  });
});

describe('PCM caption reconciliation', () => {
  it('refines a provisional phrase, keeps a separate later repetition and settles the last window at Stop', () => {
    const a = windowOf(0, 6000, turn(1500, 3600, 'No, no, wait.'), turn(6100, 6800, 'I agree', '2'));
    const b = windowOf(6000, 12000, turn(6200, 7500, 'I agree only if we cap spend.', '2'),
      turn(9100, 9800, 'No, no, that works.'), turn(12200, 12800, 'One more thing.'));
    expect(reconcileWindowPassages([a]).provisional.map(t => t.text)).toEqual(['I agree']);
    const { committed, provisional } = reconcileWindowPassages([a, b]);
    expect(committed.map(t => t.text)).toEqual(['No, no, wait.', 'I agree only if we cap spend.', 'No, no, that works.']);
    expect(provisional.map(t => t.text)).toEqual(['One more thing.']);
    expect(reconcileWindowPassages([a, b], { final: true }).committed).toEqual([...committed, ...provisional]);
  });

  it('keeps a committed prefix, removes only repeated boundary words, and preserves another speaker', () => {
    const a = windowOf(0, 6000, turn(5200, 6500, 'The plan is approved.'));
    const b = windowOf(6000, 12000, turn(6000, 7200, 'is approved, for now.'), turn(6100, 6500, 'Approved!', '2'));
    expect(reconcileWindowPassages([a, b]).committed.map(t => t.text)).toEqual(['The plan is approved.', 'for now.', 'Approved!']);
  });

  it('retains an unmatched provisional phrase if the next window has no words', () => {
    const draft = turn(6100, 6800, 'A short reply.');
    const a = windowOf(0, 6000, draft);
    expect(reconcileWindowPassages([a, windowOf(6000, 12000)]).committed).toEqual([draft]);
  });
});
