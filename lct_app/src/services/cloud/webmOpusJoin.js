// Joins several browser recordings (one Opus track in WebM each) into one file without decoding: the Opus packets
// are copied and only the container around them is written again. One part is in memory at a time.
//
// Test intent: tests/intent/map-view-download-audio.md ("Joining").
// What real recorders write (Chrome 158, 2026-11-30): one SimpleBlock per 60 ms packet; with a timeslice, a Segment
// and Clusters of unknown size; without one, known sizes plus SeekHead, Duration and Cues. A recording cut short by a
// crash ends in the middle of an element. Anything else is refused, never guessed at: the caller then keeps the parts
// as they are.

const ID = { EBML: 0x1a45dfa3, Segment: 0x18538067, SeekHead: 0x114d9b74, Info: 0x1549a966, Tracks: 0x1654ae6b, Cluster: 0x1f43b675, Cues: 0x1c53bb6b,
  Tags: 0x1254c367, Chapters: 0x1043a770, Attachments: 0x1941a469, Void: 0xec, Crc: 0xbf, Timecode: 0xe7, Position: 0xa7, PrevSize: 0xab,
  SimpleBlock: 0xa3, BlockGroup: 0xa0, Block: 0xa1, BlockDuration: 0x9b, DiscardPadding: 0x75a2, ReferenceBlock: 0xfb,
  TrackEntry: 0xae, TrackNumber: 0xd7, TrackType: 0x83, CodecID: 0x86, CodecPrivate: 0x63a2, CodecDelay: 0x56aa, Audio: 0xe1, ContentEncodings: 0x6d80, TimecodeScale: 0x2ad7b1 };
// Opened as they come, whether their size is known or not; everything in them is read in one pass.
const OPENED = new Set([ID.Segment, ID.Cluster, ID.BlockGroup]);
const SKIPPED = new Set([ID.EBML, ID.SeekHead, ID.Cues, ID.Tags, ID.Chapters, ID.Attachments, ID.Void, ID.Crc, ID.Position, ID.PrevSize, ID.BlockDuration, ID.DiscardPadding, ID.ReferenceBlock]);
const NUMBERS = new Set([ID.Timecode, ID.Position, ID.PrevSize, ID.BlockDuration, ID.DiscardPadding, ID.ReferenceBlock]);
const MAX_PACKET = 16 * 1024; // RFC 6716: at most 48 frames of 1,275 bytes in 120 ms; a recorder's are far smaller.
const CLUSTER_MS = 5000;
// Between two packets of one recorder. A larger jump is a damaged time, not a pause: a paused recorder writes no gap.
const MAX_GAP_MS = 10_000, MAX_BACK_MS = 1000;

const refuse = why => { throw Object.assign(new Error(`This audio cannot be joined: ${why}.`), { code: 'not_joinable' }); };

function elementAt(bytes, at) {
  const number = (from, keepMarker) => {
    const first = bytes[from];
    if (first === undefined) return null;
    let length = 1;
    while (length <= 8 && !(first & (0x80 >> (length - 1)))) length += 1;
    if (length > (keepMarker ? 4 : 8)) refuse('it is not a WebM recording');
    if (from + length > bytes.length) return null;
    let value = keepMarker ? first : first & (0xff >> length), unknown = !keepMarker && value === (0xff >> length);
    for (let i = 1; i < length; i += 1) { value = value * 256 + bytes[from + i]; unknown &&= bytes[from + i] === 0xff; }
    return { value, length, unknown };
  };
  const id = number(at, true), size = id && number(at + id.length, false);
  return size ? { id: id.value, start: at + id.length + size.length, size: size.value, unknown: size.unknown } : null;
}
const children = bytes => {
  const found = new Map();
  for (let at = 0; at < bytes.length;) {
    const element = elementAt(bytes, at);
    if (!element || element.unknown || element.start + element.size > bytes.length) refuse('its track description is damaged');
    if (!found.has(element.id)) found.set(element.id, []);
    found.get(element.id).push(bytes.subarray(element.start, element.start + element.size));
    at = element.start + element.size;
  }
  return found;
};
const integer = bytes => (bytes || []).reduce((value, byte) => value * 256 + byte, 0);
const hex = bytes => Array.from(bytes || [], byte => byte.toString(16).padStart(2, '0')).join('');

function trackOf(tracks) {
  const entries = children(tracks).get(ID.TrackEntry) || [];
  if (entries.length !== 1) refuse('it does not have exactly one track');
  const entry = children(entries[0]), one = id => entry.get(id)?.[0];
  if (integer(one(ID.TrackType)) !== 2 || new TextDecoder().decode(one(ID.CodecID)) !== 'A_OPUS') refuse('it is not Opus audio');
  if (one(ID.ContentEncodings)) refuse('its packets are compressed');
  const number = integer(one(ID.TrackNumber));
  // Everything that decides how a packet is decoded; the track's random id does not.
  return { number, entry: entries[0], key: [number, hex(one(ID.CodecPrivate)), hex(one(ID.Audio)), hex(one(ID.CodecDelay))].join('|') };
}

/** Length of one Opus packet in milliseconds, from its own header (RFC 6716, 3.1). */
export function opusPacketMs(packet) {
  const config = packet[0] >> 3, code = packet[0] & 3;
  const frame = config < 12 ? [10, 20, 40, 60][config % 4] : config < 16 ? [10, 20][config % 2] : [2.5, 5, 10, 20][config % 4];
  return frame * (code === 0 ? 1 : code === 3 ? packet[1] & 0x3f : 2);
}

/** One part's track and its packets in order. `cutShort`: the file ends inside an element, which is left out. */
export function readWebmOpus(bytes) {
  const header = elementAt(bytes, 0);
  if (header?.id !== ID.EBML) refuse('it is not a WebM recording');
  // Stopped within about 50 ms, Chrome writes the header and the space it had reserved, all zeros: nothing was recorded.
  const rest = bytes.subarray(header.start + header.size);
  if (rest.length && rest.every(byte => byte === 0)) return { track: null, packets: [], cutShort: false, empty: true };
  let track = null, scale = 1, cluster = null, opened = false, cutShort = false;
  const packets = [];
  for (let at = 0; at < bytes.length;) {
    const element = elementAt(bytes, at);
    if (!element) { cutShort = true; break; }
    const { id, start, size, unknown } = element;
    // A second Segment or track list means two recordings in one part, whose times start again.
    if ((id === ID.Segment && opened) || (id === ID.Tracks && track)) refuse('it holds more than one recording');
    if (OPENED.has(id)) { at = start; opened ||= id === ID.Segment; cutShort ||= !unknown && start + size > bytes.length; if (id === ID.Cluster) cluster = null; continue; }
    const isBlock = id === ID.SimpleBlock || id === ID.Block;
    if (unknown || (isBlock && size > MAX_PACKET) || (NUMBERS.has(id) && size > 8)) refuse('it is damaged');
    if (!isBlock && !SKIPPED.has(id) && ![ID.Info, ID.Tracks, ID.Timecode].includes(id)) refuse('it is damaged');
    // Cut off inside a packet, a number or the index at the end: the file ends there. Inside anything else that would be
    // skipped, the rest is not missing but hidden.
    if (start + size > bytes.length) { if (packets.length && SKIPPED.has(id) && !NUMBERS.has(id) && id !== ID.Cues) refuse('it is damaged'); cutShort = true; break; }
    const body = bytes.subarray(start, start + size);
    if (id === ID.Info) scale = (integer(children(body).get(ID.TimecodeScale)?.[0]) || 1e6) / 1e6;
    else if (id === ID.Tracks) track = trackOf(body);
    else if (id === ID.Timecode) cluster = integer(body);
    else if (isBlock) {
      if (!track || cluster === null || size < 5 || body[0] !== (0x80 | track.number)) refuse('it has audio outside its track');
      if (body[3] & 0x06) refuse('its packets are laced');
      const ms = opusPacketMs(body.subarray(4));
      if (!ms) refuse('it is damaged');
      const time = (cluster + ((body[1] << 24) >> 16 | body[2])) * scale, step = packets.length ? time - packets.at(-1).at : 0;
      if (step > MAX_GAP_MS || step < -MAX_BACK_MS) refuse('its times are damaged');
      packets.push({ at: time, ms, data: body.subarray(4) });
    }
    at = start + size;
  }
  return { track, packets, cutShort };
}

const be = (value, length) => { const out = new Uint8Array(length); for (let i = length - 1, rest = value; i >= 0; i -= 1) { out[i] = rest % 256; rest = Math.floor(rest / 256); } return out; };
const idBytes = id => be(id, id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1);
const sizeBytes = size => { const out = be(size, 8); out[0] = 0x01; return out; };
const concat = parts => { const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0)); let at = 0; for (const part of parts) { out.set(part, at); at += part.length; } return out; };
const element = (id, ...body) => { const content = concat(body); return concat([idBytes(id), sizeBytes(content.length), content]); };
const number = (id, value, length = 8) => element(id, be(value, length));
const text = (id, value) => element(id, new TextEncoder().encode(value));

/**
 * `parts`: Blobs in order. Resolves to { blob, ms, starts, cutShort } (starts: where each
 * part begins in the file, in ms; cutShort: some part ended in the middle of a packet, or
 * held none), or throws with code 'not_joinable'. `keepGoing` is asked before each part; false stops with 'stopped'.
 *
 * A part follows the one before it at that part's last packet plus the packet's own length, so the total is the
 * recorded audio. The moments between two recorders, which nobody recorded, take no time in the file.
 */
export async function joinWebmOpus(parts, { keepGoing = () => true } = {}) {
  let first = null, offset = 0, cutShort = false, bytes = 0;
  const bodies = [], cues = [], starts = [];
  for (const part of parts) {
    if (!keepGoing()) throw Object.assign(new Error('Stopped.'), { code: 'stopped' });
    const { track, packets, cutShort: ended, empty } = readWebmOpus(new Uint8Array(await part.arrayBuffer()));
    cutShort ||= ended || (!packets.length && !empty);
    starts.push(offset);
    if (!packets.length) continue;
    if (first && track.key !== first.key) refuse('its parts were recorded with different settings');
    first ||= { number: track.number, key: track.key, entry: track.entry.slice() };
    const base = packets[0].at, clusters = [];
    let open = null;
    const close = () => {
      if (!open) return;
      const cluster = element(ID.Cluster, number(ID.Timecode, open.at), ...open.blocks);
      cues.push({ at: open.at, position: bytes }); bytes += cluster.length; clusters.push(cluster); open = null;
    };
    let last = offset;
    for (const packet of packets) {
      // Recorders stamp packets with the clock, which can stand still or step back by a few milliseconds.
      const at = Math.max(last, Math.round(offset + packet.at - base));
      if (!open || at - open.at >= CLUSTER_MS) { close(); open = { at, blocks: [] }; }
      open.blocks.push(element(ID.SimpleBlock, Uint8Array.of(0x80 | first.number), be(at - open.at, 2), Uint8Array.of(0x80), packet.data));
      last = at;
    }
    close();
    offset = Math.round(last + packets.at(-1).ms);
    bodies.push(new Blob([concat(clusters)])); // out of this page's heap before the next part is read
  }
  if (!first) refuse('it holds no audio');
  const duration = new Uint8Array(8); new DataView(duration.buffer).setFloat64(0, offset);
  const info = element(ID.Info, number(ID.TimecodeScale, 1e6, 4), element(0x4489, duration), text(0x4d80, 'lct'), text(0x5741, 'lct'));
  const tracks = element(ID.Tracks, element(ID.TrackEntry, first.entry));
  const cuesOf = start => element(ID.Cues, ...cues.map(cue => element(0xbb, number(0xb3, cue.at),
    element(0xb7, number(0xf7, first.number, 1), number(0xf1, start + cue.position)))));
  const clustersAt = info.length + tracks.length + cuesOf(0).length; // every number in the index has a fixed length
  const header = element(ID.EBML, number(0x4286, 1, 1), number(0x42f7, 1, 1), number(0x42f2, 4, 1), number(0x42f3, 8, 1), text(0x4282, 'webm'), number(0x4287, 4, 1), number(0x4285, 2, 1));
  const head = concat([header, idBytes(ID.Segment), sizeBytes(clustersAt + bytes), info, tracks, cuesOf(clustersAt)]);
  return { blob: new Blob([head, ...bodies], { type: 'audio/webm' }), ms: offset, starts, cutShort };
}
