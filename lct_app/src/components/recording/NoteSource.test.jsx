// Test intent: tests/intent/note-to-audio.md. All words are synthetic; the joiner and the player are stubbed.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const prepare = vi.fn();
vi.mock('../../services/cloud/playableAudio.js', async importOriginal => ({ ...await importOriginal(), preparePlayableAudio: (...args) => prepare(...args) }));
import NoteSource, { notePassages } from './NoteSource.jsx';

const u = n => `u${n}`;
const utterances = Array.from({ length: 20 }, (_, i) => ({ id: u(i + 1), text: `Words ${i + 1}.`, speaker_id: i % 2 ? 'segment-3:1' : '1', timestamp_start: i * 10, timestamp_end: i * 10 + 9 }));
const bundle = { utterances };
const node = (...ids) => ({ id: 'n', node_name: 'A note', summary: 'What it says.', source_ref: { utterance_ids: ids } });
const part = complete => ({ number: 1, blob: new Blob(['x'], { type: 'audio/webm' }), mimeType: 'audio/webm', complete });
const audio = { complete: true, segments: [part(true)] };
let root, container, created, revoked, played;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; created = []; revoked = []; played = [];
  prepare.mockReset(); prepare.mockResolvedValue({ blob: new Blob(['x']), toAudio: s => s + 0.5, toTranscript: s => s - 0.5 });
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => { created.push(`blob:${created.length + 1}`); return created.at(-1); }; static revokeObjectURL = url => revoked.push(url); });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function () { played.push(this.currentTime); return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(1);
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const render = props => act(async () => root.render(<NoteSource bundle={bundle} node={node(u(2), u(1))} onClose={() => {}} {...props} />));
const rows = () => [...container.querySelectorAll('li')].map(li => li.textContent);
const button = name => [...container.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent) === name);
const click = name => act(async () => button(name).click());

describe('which passages', () => {
  it('those the note cites, in the order they were said, whatever order it cites them in', () => {
    expect(notePassages(bundle, node(u(5), u(2), 'gone')).map(p => p.id)).toEqual([u(2), u(5)]);
    expect(notePassages(bundle, { id: 'x' })).toEqual([]);
    expect(notePassages({}, node(u(1)))).toEqual([]);
  });
  it('only those of the visit that was opened; all of them when that visit cites none or is not there', () => {
    const cited = node(u(2), u(3), u(9));
    expect(notePassages(bundle, cited, { utteranceId: u(2), endUtteranceId: u(4) }).map(p => p.id)).toEqual([u(2), u(3)]);
    expect(notePassages(bundle, cited, { utteranceId: u(9) }).map(p => p.id)).toEqual([u(9)]);
    expect(notePassages(bundle, cited, { utteranceId: u(5), endUtteranceId: u(6) })).toHaveLength(3);
    expect(notePassages(bundle, cited, { utteranceId: 'gone' })).toHaveLength(3);
  });
});

describe('the panel', () => {
  it('says when each passage was said, by whom, and the words', async () => {
    await render({ speakerNames: { 1: 'Mirela' } });
    expect(rows()).toEqual(['0:00 · MirelaWords 1.', '0:10 · Speaker 1 · part 3Words 2.']);
    expect(container.textContent).toContain('What it says.');
  });
  it('shows twelve and offers the rest', async () => {
    await render({ node: node(...utterances.map(x => x.id)) });
    expect(rows()).toHaveLength(12);
    await click('Show 8 more');
    expect(rows()).toHaveLength(20);
    await render({ node: { ...node(...utterances.map(x => x.id)), id: 'other' } });
    expect(rows()).toHaveLength(12);
  });
  it('finds a passage in the transcript, when there is one to find it in', async () => {
    const onShowInTranscript = vi.fn();
    await render({ onShowInTranscript });
    await click('0:10 · Speaker 1 · part 3Words 2.');
    expect(onShowInTranscript).toHaveBeenCalledWith({ start: 10, end: 19 });
    await render({ onShowInTranscript: null });
    expect(button('0:10 · Speaker 1 · part 3Words 2.')).toBeUndefined();
    expect(rows()).toHaveLength(2);
  });
  it('a passage without a time is words only', async () => {
    await render({ bundle: { utterances: [{ id: u(1), text: 'Untimed.', speaker_id: null, timestamp_start: null }] }, audio, onShowInTranscript: () => {} });
    expect(rows()).toEqual(['Untimed.']);
    expect(container.querySelectorAll('li button')).toHaveLength(0);
  });
  it('says so when the note names no passage', async () => {
    await render({ node: { id: 'n', node_name: 'Empty' } });
    expect(container.textContent).toContain('This note names no passage.');
  });
  it('closes', async () => {
    const onClose = vi.fn();
    await render({ onClose }); await click('Close idea');
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe('playing', () => {
  it('prepares nothing until play is pressed, then plays from that moment of the audio', async () => {
    await render({ audio });
    expect(prepare).not.toHaveBeenCalled(); expect(created).toEqual([]); expect(container.querySelector('audio')).toBeNull();
    await click('Play from 0:10');
    expect(container.querySelector('audio').getAttribute('src')).toBe('blob:1');
    expect(played).toEqual([10.5]);
    await click('Play from 0:00');
    expect(played).toEqual([10.5, 0.5]);
    await click('Play from 0:00'); // the same moment again
    expect(played).toEqual([10.5, 0.5, 0.5]);
    expect(prepare).toHaveBeenCalledTimes(1);
  });
  it('keeps a press made while the audio is being prepared, and prepares once', async () => {
    let ready; prepare.mockImplementation(() => new Promise(resolve => { ready = resolve; }));
    await render({ audio });
    await click('Play from 0:10'); await click('Play from 0:00');
    expect(container.textContent).toContain('Preparing the audio…');
    expect(prepare).toHaveBeenCalledTimes(1);
    await act(async () => ready({ blob: new Blob(['x']), toAudio: s => s + 0.5 }));
    expect(played).toEqual([0.5]);
    expect(container.textContent).not.toContain('Preparing the audio…');
  });
  it('waits for the player to know the audio before moving in it', async () => {
    HTMLMediaElement.prototype.__lookupGetter__('readyState'); vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(0);
    await render({ audio }); await click('Play from 0:10');
    expect(played).toEqual([]);
    await act(async () => container.querySelector('audio').dispatchEvent(new Event('loadedmetadata')));
    expect(played).toEqual([10.5]);
  });
  it('offers no play without audio, with audio still being written, or while the microphone is on', async () => {
    const plays = () => container.querySelectorAll('[aria-label^="Play from"]').length;
    await render({ audio: null }); expect(plays()).toBe(0);
    await render({ audio: { segments: [part(false)] } }); expect(plays()).toBe(0);
    await render({ audio, playbackBlocked: 'Pause or stop to listen.' });
    expect(plays()).toBe(0); expect(container.textContent).toContain('Pause or stop to listen.');
    await render({ audio }); expect(plays()).toBe(2);
  });
  it('a press is not kept over a stretch of recording', async () => {
    await render({ audio }); await click('Play from 0:10');
    await render({ audio, playbackBlocked: 'Pause or stop to listen.' });
    expect(container.querySelector('audio')).toBeNull(); expect(revoked).toEqual(['blob:1']);
    await render({ audio });
    expect(played).toEqual([10.5]);
  });
  it('the same audio coming back is prepared again, not shown with the address that was released', async () => {
    await render({ audio }); await click('Play from 0:10');
    await render({ audio, playbackBlocked: 'Pause or stop to listen.' });
    await render({ audio });
    expect(container.querySelector('audio')).toBeNull();
    await click('Play from 0:00');
    expect(container.querySelector('audio').getAttribute('src')).toBe('blob:2');
    expect(played).toEqual([10.5, 0.5]);
  });
  it('does not stay on preparing, or on failed, when the microphone interrupted it', async () => {
    prepare.mockImplementationOnce(() => new Promise(() => {}));
    await render({ audio }); await click('Play from 0:10');
    await render({ audio, playbackBlocked: 'Pause or stop to listen.' }); await render({ audio });
    expect(container.textContent).not.toContain('Preparing the audio…');
    await click('Play from 0:00'); expect(played).toEqual([0.5]);
  });
  it('a press is not kept for another note or another visit of it', async () => {
    let ready; prepare.mockImplementation(() => new Promise(resolve => { ready = () => resolve({ blob: new Blob(['x']), toAudio: s => s }); }));
    await render({ audio }); await click('Play from 0:10');
    await render({ audio, node: { ...node(u(1)), id: 'other' } }); await act(async () => ready());
    expect(played).toEqual([]);
    await click('Play from 0:00'); expect(played).toEqual([0]);
    const other = { ...audio }, both = node(u(2), u(1));
    await render({ audio: other, node: both }); await click('Play from 0:10');
    await render({ audio: other, node: both, range: { utteranceId: u(1) } });
    await act(async () => ready()); expect(played).toEqual([0]);
  });
  it('says so when the parts cannot be joined, and keeps the words', async () => {
    prepare.mockResolvedValue(null);
    await render({ audio }); await click('Play from 0:10');
    expect(container.textContent).toContain('could not be joined for playing');
    expect(button('Play from 0:10')).toBeUndefined();
    expect(rows()).toHaveLength(2);
  });
  it('a fault while preparing is reported like parts that cannot be joined', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    prepare.mockRejectedValue(new Error('synthetic read fault'));
    await render({ audio }); await click('Play from 0:10');
    expect(container.textContent).toContain('could not be joined for playing');
    expect(warn.mock.calls[0].join(' ')).toContain('synthetic read fault');
  });
  it('releases the audio on new audio and on leaving, and stops preparing what nobody waits for', async () => {
    await render({ audio }); await click('Play from 0:10');
    let keepGoing, ready; prepare.mockImplementation((_parts, options) => { keepGoing = options.keepGoing; return new Promise(resolve => { ready = resolve; }); });
    await render({ audio: { ...audio } });
    expect(revoked).toEqual(['blob:1']); expect(container.querySelector('audio')).toBeNull();
    await click('Play from 0:10');
    expect(keepGoing()).toBe(true);
    await act(async () => root.unmount()); root = createRoot(container);
    expect(keepGoing()).toBe(false);
    await act(async () => ready({ blob: new Blob(['x']), toAudio: s => s }));
    expect(created).toEqual(['blob:1']);
  });
});
