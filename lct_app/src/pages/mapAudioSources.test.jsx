// Test intent: tests/intent/map-view-download-audio.md. Each page that can open the map view says whether its map
// comes from audio. The map panel and the pages' data hooks are stand-ins; the pages are real.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ restored: null }));
vi.mock('../components/recording/RecordingConversationMap.jsx', () => ({ default: ({ hasAudio }) => <output data-testid="map">{String(Boolean(hasAudio))}</output> }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => null }));
vi.mock('../services/cloud/localConversationStore.js', () => ({ readLocalConversation: async () => fixture.restored, saveLocalConversation: async () => 'revision', readCachedAudioTranscript: async () => null }));
const id = '00000000-0000-4000-8000-000000000001';
const transcript = vi.hoisted(() => ({ finalText: 'Synthetic words.', partialText: '', partialTokens: [], finalTokens: [{ text: 'Synthetic words.', speaker: 'S1', startMs: 0, endMs: 900 }] }));
vi.mock('../hooks/useSiteMeeting.js', () => ({ useSiteMeeting: () => ({ data: { transcript, meeting: { state: 'active' }, snapshot: { state: 'joined', recording_state: 'in_progress', start_timestamp_ms: 1 } }, error: '', refresh() {} }) }));
vi.mock('../hooks/useMeetingArchive.js', () => ({ useMeetingArchive: () => ({ archive: { status: { state: 'saved' }, retry() {} }, liveAudio: { parts: 0 }, map: null, mapReady() {}, retention: 'local', ready: true, restored: null, error: '', retryAudio() {} }) }));
import SitesMeetingView from './SitesMeetingView.jsx';
import SitesAudioImport from './SitesAudioImport.jsx';
import SitesYouTubeImport from './SitesYouTubeImport.jsx';

let root, host;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; localStorage.clear();
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:fixture'; static revokeObjectURL = () => {}; });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const restored = source => ({ id, stage: 'stopped', title: 't', transcript, map: null, segments: [], audio: null, revision: 'r', updatedAt: 1, recording: { id, startedAt: 1, transcribe: true, retention: 'local', source } });

it.each([
  ['a meeting', true, () => <SitesMeetingView id={id} />, '/meeting/x', null],
  ['an imported audio file', true, () => <SitesAudioImport />, `/import-audio?local=${id}`, 'audio-import'],
  ['a YouTube transcript', false, () => <SitesYouTubeImport />, `/import-youtube?local=${id}`, 'youtube-import'],
])('%s: audio=%s', async (_, audio, page, path, source) => {
  fixture.restored = source ? restored(source) : null;
  await act(async () => root.render(<MemoryRouter initialEntries={[path]}>{page()}</MemoryRouter>));
  for (let i = 0; i < 50 && !host.querySelector('[data-testid="map"]'); i++) await act(async () => new Promise(resolve => setTimeout(resolve, 10)));
  expect(host.querySelector('[data-testid="map"]')?.textContent).toBe(String(audio));
});
