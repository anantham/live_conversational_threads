// Test intent: tests/intent/map-view-download-audio.md. A stub stands in for the browser store.
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const joiner = vi.hoisted(() => ({ join: null }));
vi.mock('../services/cloud/webmOpusJoin.js', () => ({ joinWebmOpus: (...args) => joiner.join(...args) }));
import { ConversationArchive } from '../services/cloud/conversationArchive.js';
import { useSavedAudioDownload } from './useSavedAudioDownload.js';

const part = (number, complete = true) => ({ number, mimeType: 'audio/webm', complete, blob: new Blob([`part ${number}`]) });
const saved = (id, segments, stage = 'stopped') => ({ id, stage, recording: { id }, audio: segments.length ? { segments, complete: segments.every(s => s.complete) } : null });
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

let root, host, latest, seen, created, revoked, downloads;
// eslint-disable-next-line react/prop-types
function Probe({ id, enabled = true, read }) { latest = useSavedAudioDownload(id, enabled, read); seen.push([id, latest]); return null; }
const render = props => act(async () => root.render(<Probe {...props} />));
const settle = () => act(async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); });
const show = async props => { await render(props); await settle(); };
const press = () => act(async () => latest.download());
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; seen = []; created = []; revoked = []; downloads = [];
  joiner.join = vi.fn(async parts => ({ blob: new Blob(parts, { type: 'audio/webm' }), cutShort: false }));
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL {
    static createObjectURL = blob => { created.push(blob); return `blob:audio-${created.length}`; };
    static revokeObjectURL = url => revoked.push(url);
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { downloads.push([this.download, this.getAttribute('href')]); });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('describes the saved audio without reading it or making an object URL until it is pressed', async () => {
  const two = [part(1), part(2, false)];
  await show({ id: 'c1', read: async () => saved('c1', two) });
  expect(latest).toMatchObject({ state: 'ready', kind: 'joined', count: 2, partial: true, busy: false, message: '' });
  expect(JSON.stringify(latest)).not.toContain('part'.concat(' 1')); expect(latest.parts).toBeUndefined();
  expect(joiner.join).not.toHaveBeenCalled(); expect(created).toEqual([]); expect(downloads).toEqual([]);
  await press();
  expect(joiner.join.mock.calls[0][0]).toEqual(two.map(p => p.blob));
  expect(downloads).toEqual([['recording-c1.webm', 'blob:audio-1']]);
  expect(revoked).toEqual([]); // still downloading
  expect(document.querySelector('a[download]')).toBeNull();
});

it('reads the store again at every press, so audio that grew since is whole', async () => {
  let stored = saved('c1', [part(1, false)], 'recording');
  await show({ id: 'c1', read: async () => stored });
  expect(latest).toMatchObject({ kind: 'file', partial: true });
  stored = saved('c1', [part(1)]); await press();
  expect(created).toEqual([stored.audio.segments[0].blob]); expect(latest.partial).toBe(false);
  stored = saved('c1', [part(1), part(2)]); await press();
  expect(joiner.join.mock.calls[0][0]).toHaveLength(2); expect(latest).toMatchObject({ kind: 'joined', count: 2 });
});

it('says so when the audio was removed since, and downloads nothing', async () => {
  let stored = saved('c1', [part(1)]);
  await show({ id: 'c1', read: async () => stored });
  stored = null; await press();
  expect(latest).toMatchObject({ state: 'none', message: 'That audio is no longer saved in this browser.' });
  expect(created).toEqual([]); expect(downloads).toEqual([]);
});

it('tells "no audio saved" from "could not be read", and can check again without losing its place', async () => {
  await show({ id: 'none', read: async () => null });
  expect(latest).toMatchObject({ state: 'none', message: '' });
  await show({ id: 'empty', read: async () => saved('empty', []) });
  expect(latest.state).toBe('none');
  const again = deferred();
  const read = vi.fn().mockRejectedValueOnce(new Error('blocked')).mockRejectedValueOnce(new Error('blocked')).mockReturnValueOnce(again.promise);
  await show({ id: 'c1', read });
  expect(latest.state).toBe('error');
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('could not be read'), 'blocked');
  await act(async () => latest.retry());
  expect(latest).toMatchObject({ state: 'error', busy: false, message: 'It still could not be read.' });
  let pending; await act(async () => { pending = latest.retry(); }); await settle();
  expect(latest).toMatchObject({ state: 'error', busy: true, message: '' }); // the button stays
  await act(async () => { again.resolve(saved('c1', [part(1)])); await pending; });
  expect(latest).toMatchObject({ state: 'ready', busy: false, message: '' }); expect(read).toHaveBeenCalledTimes(3);
});

it('a synchronous failure of the store is an error too', async () => {
  await show({ id: 'c1', read: () => { throw new Error('denied'); } });
  expect(latest.state).toBe('error');
});

it.each([['reading', () => {}, true], ['joining', () => { joiner.join.mockRejectedValueOnce(new Error('memory')); }, false]])('keeps the offer when %s fails at a press, says so, and clears the message on the next press', async (_, breakIt, readFails) => {
  const two = saved('c1', [part(1), part(2)]);
  const read = vi.fn().mockResolvedValueOnce(two); if (readFails) read.mockRejectedValueOnce(new Error('blocked')); read.mockResolvedValue(two);
  await show({ id: 'c1', read }); breakIt();
  await press();
  expect(latest).toMatchObject({ state: 'ready', busy: false, message: 'The audio could not be read. Nothing was downloaded. Try again.' });
  expect(downloads).toEqual([]);
  await press();
  expect(latest.message).toBe(''); expect(downloads).toHaveLength(1);
});

it('passes on what the person should know about the file', async () => {
  joiner.join.mockResolvedValue({ blob: new Blob(['j']), cutShort: true });
  await show({ id: 'c1', read: async () => saved('c1', [part(1), part(2)]) }); await press();
  expect(latest.message).toContain('cut short'); expect(downloads).toHaveLength(1);
});

it('is busy while it works, and a second press meanwhile does nothing', async () => {
  const gate = deferred(); joiner.join.mockReturnValueOnce(gate.promise);
  await show({ id: 'c1', read: async () => saved('c1', [part(1), part(2)]) });
  let pending; await act(async () => { pending = [latest.download(), latest.download(), latest.retry()]; }); await settle();
  expect(latest.busy).toBe(true);
  await act(async () => { gate.resolve({ blob: new Blob(['j']), cutShort: false }); await Promise.all(pending); });
  expect(downloads).toHaveLength(1); expect(latest.busy).toBe(false);
  await press(); expect(downloads).toHaveLength(2);
});

it('releases every URL on a switch and on leaving, and never shows the previous audio', async () => {
  const read = async id => saved(id, id === 'c1' ? [part(1), part(2)] : [part(7)]);
  await show({ id: 'c1', read }); await press(); await press();
  await show({ id: 'c2', read });
  expect(revoked).toEqual(['blob:audio-1', 'blob:audio-2']);
  expect(latest).toMatchObject({ kind: 'file', count: 1 });
  for (const [id, value] of seen) expect(value.count).toBeLessThanOrEqual(id === 'c1' ? 2 : 1);
  expect(seen.find(([id]) => id === 'c2')[1]).toMatchObject({ state: 'checking', count: 0, busy: false, message: '' });
  await press();
  await act(async () => root.unmount()); root = createRoot(host);
  expect(revoked).toEqual(['blob:audio-1', 'blob:audio-2', 'blob:audio-3']);
});

it.each(['switch', 'leave', 'disable'].flatMap(how => ['read', 'join'].map(during => [how, during])))('a %s during the %s of a pressed download downloads nothing', async (how, during) => {
  const gate = deferred(); let calls = 0;
  const value = saved('c1', [part(1), part(2)]);
  const read = id => id === 'c2' ? Promise.resolve(null) : (calls++ && during === 'read' ? gate.promise : Promise.resolve(value));
  if (during === 'join') joiner.join.mockReturnValueOnce(gate.promise.then(() => ({ blob: new Blob(['j']), cutShort: false })));
  await show({ id: 'c1', read });
  let pending; await act(async () => { pending = latest.download(); }); await settle();
  const keepGoing = joiner.join.mock.calls[0]?.[1].keepGoing; if (keepGoing) expect(keepGoing()).toBe(true);
  if (how === 'leave') { await act(async () => root.unmount()); root = createRoot(host); }
  else await show(how === 'switch' ? { id: 'c2', read } : { id: 'c1', enabled: false, read });
  if (keepGoing) expect(keepGoing()).toBe(false);
  await act(async () => { gate.resolve(value); await pending; });
  expect(created).toEqual([]); expect(downloads).toEqual([]);
  if (how !== 'leave') expect(latest).toMatchObject({ count: 0, message: '', busy: false });
});

it('a first read that ends after a switch, even in failure, does not change the new conversation', async () => {
  const slow = deferred(), failing = deferred();
  const read = id => ({ c1: slow.promise, c2: failing.promise }[id] || Promise.resolve(saved(id, [part(3)])));
  await render({ id: 'c1', read }); await settle(); await render({ id: 'c2', read }); await settle(); await show({ id: 'c3', read });
  await act(async () => { slow.resolve(saved('c1', [part(1), part(2)])); failing.reject(new Error('late')); }); await settle();
  expect(latest).toMatchObject({ state: 'ready', kind: 'file', count: 1 }); expect(console.warn).not.toHaveBeenCalled();
});

it('a switch while the save is awaited reads nothing for the old conversation', async () => {
  const write = deferred(), archive = new ConversationArchive({ id: 'c1' }, { write: () => write.promise });
  archive.update({ segments: [part(1)] }); const left = archive.flush();
  const read = vi.fn(async id => saved(id, [part(1)]));
  await show({ id: 'c1', read }); await show({ id: 'c2', read });
  await act(async () => { write.resolve('r'); await left; }); await settle();
  expect(read.mock.calls).toEqual([['c2']]);
});

it('the old conversation finishing does not end the new one being busy', async () => {
  const first = deferred(), second = deferred(); joiner.join.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const read = async id => saved(id, [part(1), part(2)]);
  await show({ id: 'c1', read }); let one, two; await act(async () => { one = latest.download(); }); await settle();
  await show({ id: 'c2', read }); await act(async () => { two = latest.download(); }); await settle();
  await act(async () => { first.resolve({ blob: new Blob(['1']), cutShort: true }); await one; });
  expect(latest).toMatchObject({ busy: true, message: '' });
  await act(async () => { second.resolve({ blob: new Blob(['2']), cutShort: false }); await two; });
  expect(latest.busy).toBe(false); expect(downloads.map(([name]) => name)).toEqual(['recording-c2.webm']);
});

it('a message about one conversation is not shown on the next', async () => {
  let stored = saved('c1', [part(1)]);
  const read = async id => (id === 'c1' ? stored : saved(id, [part(1)]));
  await show({ id: 'c1', read }); stored = null; await press();
  expect(latest.message).not.toBe('');
  seen.length = 0; await show({ id: 'c2', read });
  expect(seen.every(([, value]) => value.message === '')).toBe(true);
});

it('reads nothing when it is not enabled or there is no conversation', async () => {
  const read = vi.fn(async () => saved('c1', [part(1)]));
  await show({ id: 'c1', enabled: false, read });
  expect(latest).toMatchObject({ state: 'off', count: 0, busy: false, message: '' });
  await press(); await act(async () => latest.retry()); await show({ id: null, read });
  expect(latest.state).toBe('off'); expect(read).not.toHaveBeenCalled(); expect(downloads).toEqual([]);
});

it('remembers that something was pressed, for this conversation only', async () => {
  let stored = saved('c1', [part(1)]);
  const read = async id => (id === 'c1' ? stored : null);
  await show({ id: 'c1', read }); expect(latest).toMatchObject({ asked: false, saving: false });
  stored = null; await press(); expect(latest).toMatchObject({ state: 'none', asked: true });
  await act(async () => latest.retry()); expect(latest).toMatchObject({ state: 'none', asked: true, message: '' });
  await show({ id: 'c2', read }); expect(latest).toMatchObject({ state: 'none', asked: false });
});

it('works under StrictMode, which mounts every effect twice', async () => {
  const read = vi.fn(async () => saved('c1', [part(1)]));
  await act(async () => root.render(<StrictMode><Probe id="c1" read={read} /></StrictMode>)); await settle();
  expect(latest.state).toBe('ready'); await press(); expect(downloads).toHaveLength(1);
});

it.each([['succeeds', false], ['fails', true]])('waits for the page that was left to finish saving this conversation, also when that save %s', async (_, fails) => {
  const first = deferred(), second = deferred(); let stored = saved('c1', [part(1, false)], 'recording');
  const writes = [first, second];
  const archive = new ConversationArchive({ id: 'c1' }, { write: async snapshot => { await writes.shift().promise; stored = saved('c1', snapshot.segments, snapshot.stage); return 'r'; } });
  archive.update({ segments: [part(1)], stage: 'recording' }); const left = archive.flush();
  archive.update({ segments: [part(1), part(2)], stage: 'stopped' }); // queued behind the write that is running
  const other = deferred(); const busyElsewhere = new ConversationArchive({ id: 'other' }, { write: () => other.promise });
  busyElsewhere.update({ segments: [part(1)] }); const elsewhere = busyElsewhere.flush();
  const read = vi.fn(async () => stored);
  await show({ id: 'c1', read });
  expect(read).not.toHaveBeenCalled(); expect(latest).toMatchObject({ state: 'checking', saving: true });
  await act(async () => { first.resolve(); }); await settle();
  expect(read).not.toHaveBeenCalled(); // the second write is the one that matters
  await act(async () => { if (fails) second.reject(new Error('quota')); else second.resolve(); await left; }); await settle();
  expect(read).toHaveBeenCalledTimes(1); // and it did not wait for the other conversation
  expect(latest).toMatchObject(fails ? { state: 'ready', count: 1, partial: true } : { state: 'ready', count: 2, partial: false });
  other.resolve('r'); await elsewhere;
});
