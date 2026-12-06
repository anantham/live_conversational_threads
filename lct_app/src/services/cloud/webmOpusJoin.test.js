// @vitest-environment node
// Test intent: tests/intent/map-view-download-audio.md ("Joining"). Hand-made WebM in the shapes real recorders write
// (see webmOpusJoin.js); tests/e2e-sites/map-view-audio.spec.js joins real recordings and plays the result.
import { describe, expect, it } from 'vitest';
import { joinWebmOpus, opusPacketMs, readWebmOpus } from './webmOpusJoin.js';

const be = (value, length) => Array.from({ length }, (_, i) => Math.floor(value / 256 ** (length - 1 - i)) % 256);
const id = hex => hex.match(/../g).map(x => parseInt(x, 16));
const el = (name, ...body) => { const content = body.flat(); return [...id(name), 0x10 | Math.floor(content.length / 2 ** 24), ...be(content.length % 2 ** 24, 3), ...content]; };
const open = (name, ...body) => [...id(name), 0x01, 255, 255, 255, 255, 255, 255, 255, ...body.flat()];
const text = value => [...new TextEncoder().encode(value)];
const head = el('1a45dfa3', el('4282', text('webm')));
const track = ({ number = 1, type = 2, codec = 'A_OPUS', uid = 7, setup = 'OpusHead', channels = 2, delay = 1 } = {}) => el('ae', el('d7', number), el('73c5', uid), el('83', type), el('86', text(codec)), el('63a2', text(setup)), el('56aa', delay), el('e1', el('9f', channels)));
const info = (scale = 1_000_000) => el('1549a966', el('2ad7b1', be(scale, 3)), el('4d80', text('Chrome')));
const tracks = (...entries) => el('1654ae6b', ...entries);
// TOC 0xff, 0x03: three 20 ms frames, the packets Chrome writes. `fill` tells packets apart.
const packet = fill => [0xff, 0x03, fill, fill];
const block = (at, fill, { number = 1, flags = 0x80, data = packet(fill) } = {}) => el('a3', 0x80 | number, be((at + 65536) % 65536, 2), flags, data);
const group = (at, fill) => el('a0', el('a1', 0x81, be(at, 2), 0, packet(fill)), el('9b', 60));
const cluster = (at, ...blocks) => el('1f43b675', el('e7', be(at, 2)), ...blocks);
const openCluster = (at, ...blocks) => open('1f43b675', el('e7', be(at, 2)), ...blocks);
const known = (...clusters) => [...head, ...el('18538067', el('114d9b74', el('ec', 0)), el('ec', 0, 0), info(), tracks(track()), ...clusters, el('1c53bb6b', el('bb', 0)))];
const live = (...clusters) => [...head, ...open('18538067', info(), tracks(track()), ...clusters)];
const blob = bytes => new Blob([Uint8Array.from(bytes)]);
const read = bytes => readWebmOpus(Uint8Array.from(bytes));
const summary = ({ packets }) => packets.map(p => [p.at, p.data[2]]);
const join = async (parts, options) => { const result = await joinWebmOpus(parts.map(blob), options); return { ...result, bytes: new Uint8Array(await result.blob.arrayBuffer()) }; };
const refused = value => expect(value).rejects.toMatchObject({ code: 'not_joinable' });

describe('opusPacketMs', () => {
  it.each([[[0xff, 3], 60], [[0xf8], 20], [[0xfa], 40], [[0xf9], 40], [[0xe0], 2.5], [[0xe8], 5], [[0xf0], 10], [[0x00], 10], [[0x08], 20], [[0x10], 40], [[0x18], 60], [[0x60], 10], [[0x68], 20], [[0xfb, 0x86], 120], [[0xfb, 0x41], 20]])('%j is %d ms', (bytes, ms) => {
    expect(opusPacketMs(Uint8Array.from(bytes))).toBe(ms);
  });
});

describe('reading one part', () => {
  it('reads packets and times with known sizes, with unknown sizes, and from block groups', () => {
    expect(summary(read(known(cluster(0, block(0, 1), block(59, 2)), cluster(300, block(0, 3)))))).toEqual([[0, 1], [59, 2], [300, 3]]);
    expect(summary(read(live(openCluster(0, block(0, 1), block(62, 2)), openCluster(302, block(5, 3)))))).toEqual([[0, 1], [62, 2], [307, 3]]);
    expect(summary(read(live(cluster(1000, block(-5, 1), group(60, 2)))))).toEqual([[995, 1], [1060, 2]]);
    expect(read(known(cluster(0, block(0, 1)))).cutShort).toBe(false);
  });
  it('follows the time scale', () => {
    expect(summary(read([...head, ...open('18538067', info(500_000), tracks(track()), cluster(200, block(20, 1)))]))).toEqual([[110, 1]]);
  });
  it.each([1, 2, 5, 9, 12])('leaves out a packet cut %d bytes short at the end, and says so', missing => {
    const bytes = live(openCluster(0, block(0, 1), block(60, 2)));
    expect(read(bytes.slice(0, -missing))).toMatchObject({ cutShort: true });
    expect(summary(read(bytes.slice(0, -missing)))).toEqual([[0, 1]]);
  });
  it('accepts the times real recorders write: jitter, a step back, and a gap of seconds', () => {
    expect(summary(read(live(openCluster(1000, block(0, 1), block(-999, 2), block(9000, 3)))))).toEqual([[1000, 1], [1, 2], [10000, 3]]);
  });
  it('a file cut inside its index has all its audio, and says it was cut', () => {
    const bytes = known(cluster(0, block(0, 1), block(60, 2)));
    expect(read(bytes.slice(0, -2))).toMatchObject({ cutShort: true, packets: { length: 2 } });
  });
  it('a known size that runs past the end is a file cut short', () => {
    const bytes = known(cluster(0, block(0, 1), block(60, 2)));
    const index = el('1c53bb6b', el('bb', 0)).length, size = block(60, 2).length;
    for (const [missing, packets] of [[index + 1, 1], [index + size, 1], [index, 2]]) { // inside the last packet, exactly before it, exactly after it
      const result = read(bytes.slice(0, -missing));
      expect(result.cutShort).toBe(true); expect(result.packets).toHaveLength(packets);
    }
  });
  it.each([
    ['text', text('not a recording')], ['nothing', []], ['an unknown element', live(cluster(0, block(0, 1), el('77', 0)))],
    ['a packet larger than Opus allows', live(cluster(0, el('a3', 0x81, 0, 0, 0x80, packet(1), new Array(17000).fill(0))))],
    ['a block that claims to be huge at the end', live(openCluster(0, block(0, 1), [0xa3, 0x1f, 255, 255, 254, 1, 2]))],
    ['a description of unknown size', [...head, ...open('18538067', open('1549a966', el('4d80', 1)), tracks(track()), cluster(0, block(0, 1)))]],
    ['a block in a cluster without a time', live(openCluster(5, block(0, 1)), open('1f43b675', block(0, 2)))],
    ['a block of unknown size', live(openCluster(0, open('a3', 1, 2, 3)))],
    ['a cluster time of absurd size', live(openCluster(0, [0xe7, 0x89, 0, 0, 0, 0, 0, 0, 0, 0, 1]))],
    ['a block before its track', [...head, ...open('18538067', info(), cluster(0, block(0, 1)))]],
    ['a block of another track', live(cluster(0, block(0, 1, { number: 2 })))],
    ['an empty block', live(cluster(0, el('a3', 0x81, 0, 0, 0x80)))],
    ['laced packets', live(cluster(0, block(0, 1, { flags: 0x84 })))],
    ['a packet of no length', live(cluster(0, block(0, 1, { data: [0xff, 0x40, 1, 1] })))],
    ['packets hidden in an element that runs past the end', live(openCluster(0, block(0, 1), [0xec, 0x10, 0, 4, 0]), openCluster(60, block(0, 2)))],
    ['a packet whose id turned into a position', live(openCluster(0, block(0, 1), el('a7', new Array(40).fill(1)), block(60, 2)))],
    ['a packet whose id turned into a size', live(openCluster(0, block(0, 1), el('ab', new Array(40).fill(1)), block(60, 2)))],
    ['a duration of absurd size', live(openCluster(0, el('a0', el('a1', 0x81, 0, 0, 0, packet(1)), el('9b', new Array(9).fill(0)))))],
    ['a time that jumps far ahead', live(openCluster(0, block(0, 1), block(10_001, 2)))],
    ['a time that jumps back', live(openCluster(5000, block(0, 1), block(-1001, 2)))],
    ['two recordings in one part', [...live(openCluster(0, block(0, 1))), ...live(openCluster(0, block(0, 2)))]],
    ['a second Segment', [...head, ...open('18538067', info(), tracks(track()), openCluster(0, block(0, 1))), ...open('18538067', openCluster(60, block(0, 2)))]],
    ['a second track list', live(openCluster(0, block(0, 1)), tracks(track()), openCluster(60, block(0, 2)))],
    ['compressed packets', [...head, ...open('18538067', info(), tracks(el('ae', el('d7', 1), el('83', 2), el('86', text('A_OPUS')), el('6d80', 1))), cluster(0, block(0, 1)))]],
    ['two tracks', [...head, ...open('18538067', info(), tracks(track(), track({ number: 2 })))]],
    ['video', [...head, ...open('18538067', info(), tracks(track({ type: 1 })))]],
    ['another codec', [...head, ...open('18538067', info(), tracks(track({ codec: 'A_VORBIS' })))]],
    ['a track description whose last field is cut', [...head, ...open('18538067', info(), tracks(el('ae', el('d7', 1), el('83', 2), el('86', text('A_OPUS')), [0xe1, 0x84, 1])), cluster(0, block(0, 1)))]],
    ['a damaged track description', [...head, ...open('18538067', info(), tracks([0xae, 0x10, 0, 0, 99, 1]))]],
    ['a hole in the middle', (() => { const bytes = live(openCluster(0, ...[0, 1, 2, 3, 4, 5].map(i => block(i * 60, 200 + i)))); bytes.splice(bytes.length - 40, 7); return bytes; })()],
  ])('refuses %s instead of guessing', (_, bytes) => { expect(() => read(bytes)).toThrow(expect.objectContaining({ code: 'not_joinable' })); });
});

describe('joining', () => {
  const part = (first, count = 3, start = 0) => known(cluster(start, ...Array.from({ length: count }, (_, i) => block(i * 60, first + i))));
  it('puts the packets of every part in order, each part after the audio before it', async () => {
    const { bytes, ms, cutShort, blob: file } = await join([part(1), live(openCluster(500, block(0, 11), block(60, 12))), part(21, 1)]);
    expect(summary(readWebmOpus(bytes))).toEqual([[0, 1], [60, 2], [120, 3], [180, 11], [240, 12], [300, 21]]);
    expect([ms, cutShort, file.type]).toEqual([360, false, 'audio/webm']);
  });
  it('says where each part begins in the file, an empty part where the next one does', async () => {
    const one = live(cluster(0, block(0, 1), block(60, 2))), none = live(cluster(0));
    expect((await join([one, none, one, one])).starts).toEqual([0, 120, 120, 240]);
  });
  it('copies each packet byte for byte, marked as playable on its own', async () => {
    const { bytes } = await join([part(1, 1), part(2, 1)]);
    expect(readWebmOpus(bytes).packets.map(p => [...p.data])).toEqual([packet(1), packet(2)]);
    const at = bytes.findIndex((b, i) => b === 0xff && bytes[i + 1] === 3 && bytes[i + 2] === 1); expect(bytes[at - 1]).toBe(0x80);
  });
  it('writes the whole length, so a player knows it', async () => {
    const { bytes } = await join([part(1), part(11)]);
    const at = bytes.findIndex((byte, i) => byte === 0x44 && bytes[i + 1] === 0x89);
    expect(new DataView(bytes.buffer).getFloat64(at + 10)).toBe(360);
  });
  it('never moves time backwards', async () => {
    const { bytes, ms } = await join([known(cluster(0, block(0, 1), block(50, 2), block(40, 3))), part(11, 1)]);
    expect(summary(readWebmOpus(bytes))).toEqual([[0, 1], [50, 2], [50, 3], [110, 11]]); expect(ms).toBe(170);
  });
  it('starts a new cluster every five seconds and at each part, and the index points at each', async () => {
    const long = known(...Array.from({ length: 4 }, (_, c) => cluster(c * 3000, ...Array.from({ length: 50 }, (_, i) => block(i * 60, 1)))));
    const { bytes } = await join([long, long]), view = new DataView(bytes.buffer);
    const clusters = []; for (let i = 0; i < bytes.length - 4; i++) if (view.getUint32(i) === 0x1f43b675) clusters.push(i);
    let segment = 0; while (view.getUint32(segment) !== 0x18538067) segment++; segment += 12;
    const cues = [], times = [];
    for (let i = 0; i < clusters[0]; i++) {
      if (bytes[i] === 0xf1 && bytes[i + 1] === 1 && bytes[i + 8] === 8) cues.push(segment + Number(view.getBigUint64(i + 9)));
      if (bytes[i] === 0xb3 && bytes[i + 1] === 1 && bytes[i + 8] === 8) times.push(Number(view.getBigUint64(i + 9)));
    }
    expect(clusters).toHaveLength(6); expect(cues).toEqual(clusters); expect(times).toEqual([0, 5040, 10080, 12000, 17040, 22080]);
    expect(Number(view.getBigUint64(segment - 8) & 0xffffffffffffffn)).toBe(bytes.length - segment);
    expect(summary(readWebmOpus(bytes)).map(([at]) => at)).toEqual(Array.from({ length: 400 }, (_, i) => i * 60));
  });
  it('can read its own output again', async () => {
    const once = await join([part(1), part(11)]);
    const twice = await join([[...once.bytes], part(21)]);
    expect(summary(readWebmOpus(twice.bytes)).map(([, fill]) => fill)).toEqual([1, 2, 3, 11, 12, 13, 21, 22, 23]);
  });
  it('a cut-short or empty part is joined as far as it goes, and reported', async () => {
    const cut = await join([live(openCluster(0, block(0, 1), block(60, 2))).slice(0, -3), part(11)]);
    expect(cut.cutShort).toBe(true); expect(summary(readWebmOpus(cut.bytes)).map(([, fill]) => fill)).toEqual([1, 11, 12, 13]);
    const empty = await join([part(1), live()]);
    expect([empty.cutShort, empty.ms]).toEqual([true, 180]);
  });
  it('a sliver that holds no audio (Stop just after a cut) neither blocks the join nor counts as cut short', async () => {
    // Byte for byte what Chrome 158 stores when a recorder is stopped within about 50 ms.
    const sliver = [...id('1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810442858102'), ...new Array(74).fill(0)];
    expect(sliver).toHaveLength(110);
    const last = await join([part(1), sliver]); expect([last.ms, last.cutShort]).toEqual([180, false]);
    const first = await join([sliver, part(1), sliver, part(11)]); expect(summary(readWebmOpus(first.bytes)).map(([, fill]) => fill)).toEqual([1, 2, 3, 11, 12, 13]);
    expect((await join([part(1), live(openCluster(0, block(0, 1), block(60, 2))).slice(0, -3), sliver])).cutShort).toBe(true);
    await refused(join([sliver, sliver]));
    await refused(join([part(1), [...sliver.slice(0, -1), 1]])); // anything else after the header is damage
  });
  it('refuses parts with different settings, but not a different random track id', async () => {
    const with_ = options => [...head, ...open('18538067', info(), tracks(track(options)), cluster(0, block(0, 1, { number: options.number || 1 })))];
    await expect(join([with_({ uid: 1 }), with_({ uid: 2 })])).resolves.toMatchObject({ ms: 120 });
    for (const options of [{ channels: 1 }, { setup: 'OpusHeax' }, { number: 2 }, { delay: 9 }]) await refused(join([with_({}), with_(options)]));
  });
  it('refuses nothing but empty parts, and one bad part among good ones', async () => {
    await refused(join([live()])); await refused(join([])); await refused(join([part(1), text('junk')]));
  });
  it('reads one part at a time and stops when told to', async () => {
    const order = []; const slow = n => ({ arrayBuffer: async () => { order.push(`start ${n}`); await Promise.resolve(); order.push(`end ${n}`); return Uint8Array.from(part(n)).buffer; } });
    await joinWebmOpus([slow(1), slow(2)]);
    expect(order).toEqual(['start 1', 'end 1', 'start 2', 'end 2']);
    let left = 1; order.length = 0;
    await expect(joinWebmOpus([slow(1), slow(2)], { keepGoing: () => left-- > 0 })).rejects.toMatchObject({ code: 'stopped' });
    expect(order).toEqual(['start 1', 'end 1']);
  });
});
