// @vitest-environment node
// Test intent: tests/intent/map-view-download-audio.md ("Joining").
import { expect, it } from 'vitest';
import { crc32, zipStore } from './zipStore.js';

const bytes = text => new TextEncoder().encode(text);
const unzip = async blob => {
  const data = new Uint8Array(await blob.arrayBuffer()), view = new DataView(data.buffer), end = data.length - 22, out = {};
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  let at = view.getUint32(end + 16, true);
  expect(at + view.getUint32(end + 12, true)).toBe(end);
  for (let i = 0; i < view.getUint16(end + 10, true); i++) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const crc = view.getUint32(at + 16, true), size = view.getUint32(at + 24, true), label = view.getUint16(at + 28, true), local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + label));
    expect(view.getUint32(local, true)).toBe(0x04034b50); expect(view.getUint16(local + 8, true)).toBe(0);
    expect(new TextDecoder().decode(data.subarray(local + 30, local + 30 + view.getUint16(local + 26, true)))).toBe(name);
    const start = local + 30 + label, body = data.subarray(start, start + size);
    expect([view.getUint32(local + 14, true), crc32(body)]).toEqual([crc, crc]);
    out[name] = new TextDecoder().decode(body); at += 46 + label;
  }
  return out;
};
it('matches the published check value, in one go and in steps', () => {
  expect(crc32(bytes('123456789'))).toBe(0xcbf43926);
  expect(crc32(bytes('6789'), crc32(bytes('12345')))).toBe(0xcbf43926);
});
it('stores every file whole under its name', async () => {
  const zip = await zipStore([{ name: 'part-1.m4a', blob: new Blob(['first']) }, { name: 'zwölf.wav', blob: new Blob(['second part']) }, { name: 'empty', blob: new Blob([]) }]);
  expect(zip.type).toBe('application/zip');
  expect(await unzip(zip)).toEqual({ 'part-1.m4a': 'first', 'zwölf.wav': 'second part', empty: '' });
});
it('refuses more than a zip can hold before reading anything, and stops when told to', async () => {
  const huge = { size: 3 * 2 ** 30, slice() { throw new Error('read'); } };
  await expect(zipStore([{ name: 'a', blob: huge }, { name: 'b', blob: huge }])).rejects.toThrow('too large for one zip');
  await expect(zipStore([{ name: 'a', blob: new Blob(['x']) }], { keepGoing: () => false })).rejects.toMatchObject({ code: 'stopped' });
});
it('reads a large file in steps of eight megabytes', async () => {
  const sizes = []; const step = 8 * 1024 * 1024;
  const blob = { size: step + 5, slice: (a, b) => ({ arrayBuffer: async () => { const n = Math.min(b, step + 5) - a; sizes.push(n); return new ArrayBuffer(n); } }) };
  await zipStore([{ name: 'a', blob }]).catch(() => {});
  expect(sizes).toEqual([step, 5]);
});
