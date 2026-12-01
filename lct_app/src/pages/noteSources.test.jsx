// Test intent: tests/intent/note-to-audio.md. The other pages with a map and a transcript: a passage of a note is found in
// the transcript, and an imported file's audio goes with its map. The map and the pages' data hooks are stand-ins.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ restored: null }));
vi.mock('../components/recording/LiveConversationGraph.jsx', () => ({ default: ({ audio, onShowInTranscript }) => (
  <button onClick={() => onShowInTranscript({ start: 0, end: 0.9 })}>{audio ? `audio ${audio.segments.length}` : 'no audio'}</button>) }));
vi.mock('../components/recording/RecordingConversationMap.jsx', () => ({ default: () => null }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => null }));
vi.mock('../services/cloud/localConversationStore.js', () => ({ readLocalConversation: async () => fixture.restored, saveLocalConversation: async () => 'revision', readCachedAudioTranscript: async () => null }));
const id = '00000000-0000-4000-8000-000000000001';
const transcript = vi.hoisted(() => ({ finalText: 'Synthetic words.', partialText: '', partialTokens: [], finalTokens: [{ text: 'Synthetic words.', speaker: 'S1', startMs: 0, endMs: 900 }] }));
vi.mock('../hooks/useSiteMeeting.js', () => ({ useSiteMeeting: () => ({ data: { transcript, meeting: { state: 'active' }, snapshot: { state: 'joined', recording_state: 'in_progress', start_timestamp_ms: 1 } }, error: '', refresh() {} }) }));
vi.mock('../hooks/useMeetingArchive.js', () => ({ useMeetingArchive: () => ({ archive: { status: { state: 'saved' }, retry() {} }, liveAudio: { parts: 0 }, map: { graph_data: [] }, mapReady() {}, retention: 'local', ready: true, restored: null, error: '', retryAudio() {} }) }));
import SitesMeetingView from './SitesMeetingView.jsx';
import SitesAudioImport from './SitesAudioImport.jsx';

let root, host;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:fixture'; static revokeObjectURL = () => {}; });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const audio = { number: 1, blob: new Blob(['x'], { type: 'audio/mpeg' }), mimeType: 'audio/mpeg', complete: true };
it.each([
  ['a meeting', 'no audio', () => <SitesMeetingView id={id} />, '/meeting/x', null],
  ['an imported audio file', 'audio 1', () => <SitesAudioImport />, `/import-audio?local=${id}`, 'audio-import'],
])('%s: %s, and its passages are found in the transcript, also when it is minimized', async (_, shown, page, path, source) => {
  fixture.restored = source ? { id, stage: 'stopped', title: 't', transcript, map: { graph_data: [] }, segments: [], audio: { ...audio, segments: [audio] }, revision: 'r', updatedAt: 1, recording: { id, startedAt: 1, transcribe: true, retention: 'local', source } } : null;
  await act(async () => root.render(<MemoryRouter initialEntries={[path]}>{page()}</MemoryRouter>));
  const map = () => [...host.querySelectorAll('button')].find(b => b.textContent === shown);
  for (let i = 0; i < 50 && !map(); i++) await act(async () => new Promise(resolve => setTimeout(resolve, 10)));
  await act(async () => host.querySelector('[aria-label="Collapse transcript"]').click());
  await act(async () => map().click());
  expect(host.querySelector('[aria-label="Transcript history"] [aria-current="true"]').textContent).toContain('Synthetic words.');
});
