// One zip of several audio parts, stored as they are (audio does not compress). Test intent:
// tests/intent/map-view-download-audio.md ("Joining"). The parts' bytes are read one part at a time for their checksum.
const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export function crc32(bytes, start = 0) {
  let crc = ~start;
  for (const byte of bytes) crc = TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}
const STEP = 8 * 1024 * 1024, LIMIT = 0xffffffff;
const little = fields => { const out = new Uint8Array(fields.reduce((sum, [, size]) => sum + size, 0)), view = new DataView(out.buffer); let at = 0;
  for (const [value, size] of fields) { if (size === 4) view.setUint32(at, value, true); else view.setUint16(at, value, true); at += size; } return out; };

export async function zipStore(files, { keepGoing = () => true } = {}) {
  const total = files.reduce((sum, { name, blob }) => sum + blob.size + 2 * new TextEncoder().encode(name).length + 76, 22);
  if (total > LIMIT || files.length > 0xffff) throw new Error('The audio is too large for one zip file. Download it from Files & export, part by part.');
  const body = [], directory = [];
  let offset = 0;
  for (const { name, blob } of files) {
    let crc = 0;
    for (let at = 0; at < blob.size; at += STEP) {
      if (!keepGoing()) throw Object.assign(new Error('Stopped.'), { code: 'stopped' });
      crc = crc32(new Uint8Array(await blob.slice(at, at + STEP).arrayBuffer()), crc);
    }
    const label = new TextEncoder().encode(name);
    // Version 2.0, names in UTF-8, stored, 1 January 1980 (a zip has no "no date").
    const shared = [[20, 2], [0x0800, 2], [0, 2], [0, 2], [0x21, 2], [crc, 4], [blob.size, 4], [blob.size, 4], [label.length, 2], [0, 2]];
    const local = little([[0x04034b50, 4], ...shared]);
    body.push(local, label, blob);
    directory.push(little([[0x02014b50, 4], [20, 2], ...shared, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]]), label);
    offset += local.length + label.length + blob.size;
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  return new Blob([...body, ...directory, little([[0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [offset, 4], [0, 2]])], { type: 'application/zip' });
}
