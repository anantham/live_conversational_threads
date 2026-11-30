// Test intent: tests/intent/map-view-download-audio.md ("Joining"): Files & export offers the same one file.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
const joiner = vi.hoisted(() => ({ join: null, zip: null }));
vi.mock('../../services/cloud/webmOpusJoin.js', () => ({ joinWebmOpus: (...args) => joiner.join(...args) }));
vi.mock('../../services/cloud/zipStore.js', () => ({ zipStore: (...args) => joiner.zip(...args) }));
import { STORAGE_LIMITS } from '../../../sites/storagePolicy.js';
import { PRIVATE_FILE_MAX_BYTES } from '../../services/privateFiles.js';
import { savedAudioPlan } from '../../services/cloud/recordingAudioFiles.js';
import RecordingAudioFiles from './RecordingAudioFiles.jsx';

const part = (number, mimeType = 'audio/webm;codecs=opus') => ({ number, mimeType, complete: true, blob: new Blob([`part ${number}`], { type: mimeType }) });
const audio = (segments, complete = true) => ({ ...segments.at(-1), segments, complete });
let root, host, created, revoked, downloads, onPrivateSave;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; created = []; revoked = []; downloads = []; onPrivateSave = vi.fn();
  joiner.join = vi.fn(async () => ({ blob: new Blob(['joined'], { type: 'audio/webm' }), cutShort: false }));
  joiner.zip = vi.fn(async () => new Blob(['zip'], { type: 'application/zip' }));
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = blob => { created.push(blob); return `blob:${created.length}`; }; static revokeObjectURL = url => revoked.push(url); });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function () { downloads.push(this.download); });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const show = (value, props = {}) => act(async () => root.render(<MemoryRouter><RecordingAudioFiles audio={value} recordingId="c1" privateEnabled busy={false} onPrivateSave={onPrivateSave} {...props} /></MemoryRouter>));
const button = text => [...host.querySelectorAll('button')].find(b => b.textContent === text);
const press = text => act(async () => button(text).click());
const openParts = () => act(async () => { const details = host.querySelector('details'); details.open = true; details.dispatchEvent(new Event('toggle')); });

it('shows nothing without audio, and one part with its player as before', async () => {
  await show(null); expect(host.textContent).toBe('');
  await show(audio([part(1)]));
  expect(host.querySelectorAll('audio')).toHaveLength(1); expect(host.querySelector('a[download]').download).toBe('recording-c1.webm'); expect(host.querySelector('details')).toBeNull();
  await press('Save audio privately'); expect(onPrivateSave.mock.calls[0][0].name).toBe('recording-c1.webm');
  expect(joiner.join).not.toHaveBeenCalled();
});
it('a recording of 600 slices is one download, with no player or URL for any slice', async () => {
  await show(audio(Array.from({ length: 600 }, (_, i) => part(i + 1))));
  expect(host.textContent).toContain('It was recorded in 600 parts and downloads as one file.'); expect(host.textContent).not.toContain('Each pause');
  expect(host.querySelectorAll('audio')).toHaveLength(0); expect(created).toEqual([]); expect(joiner.join).not.toHaveBeenCalled();
  await press('Download audio');
  expect(joiner.join.mock.calls[0][0]).toHaveLength(600); expect(downloads).toEqual(['recording-c1.webm']); expect(revoked).toEqual([]);
  await act(async () => root.unmount()); root = createRoot(host); expect(revoked).toEqual(['blob:1']);
});
it('has the same name as in the map view', async () => {
  for (const segments of [[part(1)], [part(1), part(2)], [part(1, 'audio/mp4'), part(2, 'audio/mp4')], [part(1, 'audio/wav'), part(2, 'audio/wav'), part(1000, 'audio/mpeg')]]) {
    await show(audio(segments)); downloads = [];
    const link = host.querySelector('a[download]');
    const name = link ? link.download : (await press([...host.querySelectorAll('button')].find(b => b.textContent.startsWith('Download audio')).textContent), downloads[0]);
    expect(name).toBe(savedAudioPlan({ id: 'c1', stage: 'stopped', recording: {}, audio: audio(segments) }).name);
  }
});
it('saves the one file privately', async () => {
  await show(audio([part(1), part(2)])); await press('Save audio privately');
  const [file, subject] = onPrivateSave.mock.calls[0];
  expect([file.name, file.type, file.size, subject]).toEqual(['recording-c1.webm', 'audio/webm', 6, 'Audio']); expect(downloads).toEqual([]);
});
it('a meeting with its MP3 offers the MP3 alone, not its pieces', async () => {
  await show(audio([part(1, 'audio/wav'), part(2, 'audio/wav'), part(1000, 'audio/mpeg')]));
  expect(host.querySelectorAll('audio')).toHaveLength(1); expect([...host.querySelectorAll('a[download]')].map(a => a.download)).toEqual(['recording-c1.mp3']);
});
it('does not send more than private storage takes, and says what can be done', async () => {
  expect(PRIVATE_FILE_MAX_BYTES).toBe(STORAGE_LIMITS.maxFileBytes);
  const sized = size => ({ blob: Object.defineProperty(new Blob(['j'], { type: 'audio/webm' }), 'size', { value: size }), cutShort: false });
  joiner.join.mockResolvedValueOnce(sized(PRIVATE_FILE_MAX_BYTES + 1));
  await show(audio([part(1), part(2)])); await press('Save audio privately');
  expect(onPrivateSave).not.toHaveBeenCalled(); expect(host.querySelector('[role="alert"]').textContent).toMatch(/2\.0 MiB per file\. Nothing was sent\. Download it, or save the separate parts/);
  joiner.join.mockResolvedValueOnce(sized(PRIVATE_FILE_MAX_BYTES)); await press('Save audio privately'); expect(onPrivateSave).toHaveBeenCalledTimes(1);
});
it('an open player stays in place when the parts need one more digit', async () => {
  const nine = Array.from({ length: 10 }, (_, i) => part(i + 1));
  await show(audio(nine.slice(0, 9))); await openParts(); const player = host.querySelector('audio');
  await show(audio(nine)); expect(host.querySelector('audio')).toBe(player);
});
it('keeps private saving off while it is not available, and absent on this device only', async () => {
  await show(audio([part(1), part(2)]), { privateEnabled: false }); expect(button('Save audio privately').disabled).toBe(true);
  await show(audio([part(1), part(2)]), { busy: true }); expect(button('Save audio privately').disabled).toBe(true);
  await show(audio([part(1), part(2)]), { localOnly: true }); expect(button('Save audio privately')).toBeUndefined();
});
it('the separate parts are there when asked for, and follow new parts', async () => {
  const three = [part(1), part(2), part(3)];
  await show(audio(three.slice(0, 2))); expect(host.querySelector('summary').textContent).toBe('Separate parts (2)');
  await openParts();
  expect([...host.querySelectorAll('a[download]')].map(a => a.download)).toEqual(['recording-c1-part-1.webm', 'recording-c1-part-2.webm']);
  await show(audio(three)); expect(host.querySelectorAll('audio')).toHaveLength(3); expect(host.querySelector('details').open).toBe(true);
  expect(created).toHaveLength(3); expect(revoked).toEqual([]);
});
it('parts of another format are named as one zip, and only the parts can be saved privately', async () => {
  await show(audio([part(1, 'audio/mp4'), part(2, 'audio/mp4')]));
  expect(host.textContent).toContain("which this browser's format keeps separate"); expect(button('Save audio privately')).toBeUndefined();
  await press('Download audio (zip of 2 parts)'); expect(downloads).toEqual(['recording-c1.zip']); expect(joiner.join).not.toHaveBeenCalled();
  await openParts(); expect(button('Save audio privately · part 1')).toBeTruthy();
});
it('parts that turn out not to be joinable download as a zip with the reason, and are not saved privately as one', async () => {
  joiner.join.mockRejectedValue(Object.assign(new Error('damaged'), { code: 'not_joinable' }));
  await show(audio([part(1), part(2)]));
  await press('Download audio'); expect(downloads).toEqual(['recording-c1.zip']); expect(host.querySelector('[role="alert"]').textContent).toContain('one zip file');
  await press('Save audio privately'); expect(onPrivateSave).not.toHaveBeenCalled(); expect(host.querySelector('[role="alert"]').textContent).toContain('Save the separate parts instead');
});
it('a failure is said, nothing is downloaded, and the next press works', async () => {
  joiner.join.mockRejectedValueOnce(new Error('memory'));
  await show(audio([part(1), part(2)])); await press('Download audio');
  expect(downloads).toEqual([]); expect(host.querySelector('[role="alert"]').textContent).toContain('Nothing was downloaded or saved');
  await press('Download audio'); expect(downloads).toHaveLength(1); expect(host.querySelector('[role="alert"]')).toBeNull();
});
it('says it is preparing, and neither doubles a press nor follows to another recording', async () => {
  let release; joiner.join.mockImplementation(() => new Promise(resolve => { release = () => resolve({ blob: new Blob(['j']), cutShort: true }); }));
  await show(audio([part(1), part(2)]));
  await press('Download audio'); await press('Download audio');
  expect(host.querySelector('[role="status"]').textContent).toBe('Preparing the audio…'); expect(joiner.join).toHaveBeenCalledTimes(1);
  const { keepGoing } = joiner.join.mock.calls[0][1]; expect(keepGoing()).toBe(true);
  await show(audio([part(5), part(6)]), { recordingId: 'c2' }); expect(keepGoing()).toBe(false);
  await act(async () => release());
  expect(downloads).toEqual([]); expect(host.querySelector('[role="status"]').textContent).toBe(''); expect(host.querySelector('[role="alert"]')).toBeNull();
  await press('Download audio'); await act(async () => release());
  expect(downloads).toEqual(['recording-c2.webm']); expect(host.querySelector('[role="alert"]').textContent).toContain('cut short');
});
it('what was said about one recording is not said about the next, also when it fails after the switch', async () => {
  joiner.join.mockResolvedValueOnce({ blob: new Blob(['j']), cutShort: true });
  await show(audio([part(1), part(2)])); await press('Download audio'); expect(host.querySelector('[role="alert"]')).not.toBeNull();
  await show(audio([part(3), part(4)]), { recordingId: 'c2' }); expect(host.querySelector('[role="alert"]')).toBeNull();
  let fail; joiner.join.mockImplementationOnce(() => new Promise((_, reject) => { fail = () => reject(new Error('late')); }));
  await press('Download audio'); await show(audio([part(5), part(6)]), { recordingId: 'c3' });
  await act(async () => fail()); expect(host.querySelector('[role="alert"]')).toBeNull();
});
