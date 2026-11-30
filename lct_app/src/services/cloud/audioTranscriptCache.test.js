// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  audioCacheKey,
  hashAudioFile,
  MAX_HASH_BYTES,
} from './audioTranscriptCache.js';
import { readCachedAudioTranscript } from './localConversationStore.js';

describe('audioTranscriptCache', () => {
  it('hashes identical audio bytes deterministically and distinguishes different bytes', async () => {
    const a = new File([new Uint8Array([1, 2, 3, 4])], 'a.wav', { type: 'audio/wav' });
    const b = new File([new Uint8Array([1, 2, 3, 4])], 'b.wav', { type: 'audio/wav' });
    const c = new File([new Uint8Array([1, 2, 3, 5])], 'c.wav', { type: 'audio/wav' });

    const ha = await hashAudioFile(a);
    const hb = await hashAudioFile(b);
    const hc = await hashAudioFile(c);

    expect(ha).toMatch(/^[0-9a-f]{64}$/);
    expect(ha).toBe(hb);
    expect(ha).not.toBe(hc);
    expect(audioCacheKey({ sha256: ha, provider: 'm5_tailnet', diarize: true })).toBe(`${ha}:m5_tailnet:d1`);
    expect(audioCacheKey({ sha256: ha, provider: 'soniox', diarize: false })).toBe(`${ha}:soniox:d0`);
  });

  it('does not read a file into memory to hash it when it is large', async () => {
    const file = new File(['synthetic'], 'long.wav');
    file.arrayBuffer = async () => new ArrayBuffer(4);
    Object.defineProperty(file, 'size', { value: MAX_HASH_BYTES, configurable: true });
    expect(await hashAudioFile(file)).toMatch(/^[0-9a-f]{64}$/);
    Object.defineProperty(file, 'size', { value: MAX_HASH_BYTES + 1 });
    file.arrayBuffer = async () => { throw new Error('read'); };
    let read = false; file.arrayBuffer = async () => { read = true; return new ArrayBuffer(4); };
    expect(await hashAudioFile(file)).toBeNull();
    expect(read).toBe(false);
  });

  it('degrades gracefully when IndexedDB is unavailable', async () => {
    expect(await readCachedAudioTranscript('abc:m5_tailnet:d1')).toBeNull();
  });
});
