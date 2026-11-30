// Test intent: tests/intent/note-to-audio.md. The real viewer, drawer and hook; the joiner and the browser store are stubs.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRecordingThreads } from '../services/cloud/recordingThreads.js';
import { stageGeneratedMap } from '../services/cloud/generatedMapHandoff.js';

const context = vi.hoisted(() => ({ state: null, store: null }));
vi.mock('react-router-dom', () => ({ useNavigate: () => () => {}, useParams: () => ({}), useLocation: () => ({ pathname: '/view', search: '', state: context.state }), Link: 'a' }));
vi.mock('../services/dataProvider', () => ({ useDataProvider: () => ({ conversations: {} }) }));
vi.mock('../hooks/useMediaQuery', () => ({ COMPACT_VIEWER_QUERY: 'fixture-compact', useMediaQuery: () => false }));
vi.mock('../services/threadsLibraryStore', () => ({ rememberThreadsArtifact: async () => ({ id: 'remembered' }), getThreadsLibraryRecord: async () => null, getThreadsLibraryRecordByDriveFileId: async () => null }));
vi.mock('../services/cloud/localConversationStore', () => ({ readLocalConversation: id => context.store(id) }));
// Joined audio that lags the transcript by 100 s, as after a long pause.
vi.mock('../services/cloud/playableAudio.js', async original => ({ ...await original(), preparePlayableAudio: async () => ({ blob: new Blob(['joined']), toAudio: s => s - 100, toTranscript: s => s + 100 }) }));
vi.mock('../components/MinimalGraph', () => ({ default: () => null }));
vi.mock('../components/MinimalLegend', () => ({ default: () => null }));
vi.mock('../components/NodeDetail', () => ({ default: () => null }));
vi.mock('../components/TimelineRibbon', () => ({ default: () => null }));
vi.mock('../components/threads/YouTubeSourcePanel', () => ({ default: () => null }));
import ThreadsViewer from './ThreadsViewer.jsx';

const ID = 'fixture-recording';
const token = (text, startMs, speaker) => ({ text, speaker, startMs, endMs: startMs + 4000 });
const { bundle } = createRecordingThreads({ recordingId: ID, startedAt: 1_790_000_000_000, complete: true,
  finalTokens: [token('Before the pause.', 1000, 'A'), token('After the pause.', 110_000, 'B'), token('Later still.', 120_000, 'A')],
  graph: { nodes: ['Before', 'After', 'Later'].map((node_name, i) => ({ id: `m${i}`, node_name, semantic_type: 'chunk', semantic_level: 1, source_ref: { utterance_ids: [`utterance-000${i + 1}`] } })), edges: [] } });
const part = number => ({ number, mimeType: 'audio/webm', complete: true, blob: new Blob([`part ${number}`]) });
let root, host;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; window.__MG_DEBUG__ = false; window.history.replaceState(null, '', '/view'); localStorage.clear();
  context.store = async () => ({ id: ID, stage: 'stopped', recording: { id: ID }, audio: { segments: [part(1), part(2)], complete: true } });
  context.state = { generatedMapId: stageGeneratedMap(bundle), remember: false };
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:joined'; static revokeObjectURL = () => {}; });
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('No network request is allowed'); }));
  vi.spyOn(HTMLMediaElement.prototype, 'readyState', 'get').mockReturnValue(1);
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); });

it('a note moves the player to its place in the audio, and the playhead stays in the transcript\'s time', async () => {
  await act(async () => root.render(<ThreadsViewer />)); await settle();
  await act(async () => [...host.querySelectorAll('[data-landscape-node] h2 button')].find(b => b.textContent === 'After').click()); await settle();
  const player = host.querySelector('audio[aria-label="Recorded conversation audio"]');
  expect(player.getAttribute('src')).toBe('blob:joined');
  expect(player.currentTime).toBe(10); // 110 s of the transcript
  const playing = () => [...host.querySelectorAll('[aria-label="Original source passages"] [data-playhead-active="true"]')].map(e => e.textContent);
  player.currentTime = 21; await act(async () => player.dispatchEvent(new Event('timeupdate')));
  expect(playing()).toEqual([expect.stringContaining('Later still.')]); // 121 s of the transcript
  player.currentTime = 11; await act(async () => player.dispatchEvent(new Event('timeupdate')));
  expect(playing()).toEqual([expect.stringContaining('After the pause.')]);
});
