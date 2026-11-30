// Test intent: tests/intent/note-to-audio.md. The joiner is a stand-in; NoteSource.test.jsx covers the panel that uses this.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
vi.mock('../services/cloud/playableAudio.js', async original => ({ ...await original(), preparePlayableAudio: async () => ({ blob: new Blob(['x']), toAudio: s => s }) }));
import { useConversationPlayback } from './useConversationPlayback.js';

const audio = () => ({ segments: [{ number: 1, blob: new Blob(['x']), mimeType: 'audio/webm', complete: true }] });
let root, host, seen, last, made;
// eslint-disable-next-line react/prop-types
function Probe({ audio: value }) { last = useConversationPlayback(value); seen.push(`${last.state} ${last.url}`.trim()); return null; }
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; seen = []; made = 0;
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => `blob:${++made}`; static revokeObjectURL = () => {}; });
  host = document.createElement('div'); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });
const render = value => act(async () => root.render(<Probe audio={value} />));

it('no render after the audio changes has the audio before it, not even the first', async () => {
  const first = audio();
  await render(first); await act(async () => last.prepare());
  expect(seen.at(-1)).toBe('ready blob:1');
  seen.length = 0; await render(audio());
  expect(new Set(seen)).toEqual(new Set(['idle']));
  await act(async () => last.prepare()); expect(seen.at(-1)).toBe('ready blob:2');
  seen.length = 0; await render(null);
  expect(seen.filter(render => render.includes('blob:'))).toEqual([]); expect(seen.at(-1)).toBe('none');
});
