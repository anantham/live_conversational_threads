// Test intent: tests/intent/note-to-audio.md. The page is real; the import itself and the map are stand-ins.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ flow: null }));
vi.mock('../hooks/useAudioImport.js', async original => ({ ...await original(), useAudioImport: () => fixture.flow }));
vi.mock('../components/recording/LiveConversationGraph.jsx', () => ({ default: ({ onShowInTranscript }) => <button onClick={() => onShowInTranscript({ start: 0, end: 0.9 })}>a passage</button> }));
vi.mock('../components/recording/RecordingConversationMap.jsx', () => ({ default: () => null }));
import SitesAudioImport from './SitesAudioImport.jsx';

const transcript = { finalText: 'Synthetic words.', partialText: '', partialTokens: [], finalTokens: [{ text: 'Synthetic words.', speaker: 'S1', startMs: 0, endMs: 900 }] };
const imported = n => new Proxy({ archive: { status: { state: 'saved' }, preference: 'local', retry() {}, update() {} }, recording: { id: `import-${n}`, startedAt: n, retention: 'local' }, audio: null, transcript,
  map: { graph_data: [] }, activity: { stage: 'stopped', message: '' }, busy: false, error: '', speechProviders: [], loading: false }, { get: (flow, key) => (key in flow ? flow[key] : typeof key === 'string' && /^(set|choose|start|cancel|map|retry|import)/.test(key) ? () => {} : undefined) });
let root, host;
beforeEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear(); vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })));
  const NativeURL = globalThis.URL; vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:fixture'; static revokeObjectURL = () => {}; });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = n => { fixture.flow = imported(n); return act(async () => root.render(<MemoryRouter><SitesAudioImport key="page" /></MemoryRouter>)); };
const marked = () => host.querySelector('[aria-label="Transcript history"] [aria-current="true"]');

it('a marked passage belongs to the file it was made on: the next file starts without a mark', async () => {
  await render(1);
  expect(marked()).toBeNull();
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'a passage').click());
  expect(marked().textContent).toContain('Synthetic words.');
  await render(1);
  expect(marked()).not.toBeNull();
  await render(2);
  expect(host.querySelector('[aria-label="Transcript history"]').textContent).toContain('Synthetic words.');
  expect(marked()).toBeNull();
});
