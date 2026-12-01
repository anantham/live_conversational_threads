// @vitest-environment jsdom
// Test intent: tests/intent/map-words-permission.md: a meeting is live only once the meeting has answered.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const id = '00000000-0000-4000-8000-000000000001';
const transcript = vi.hoisted(() => ({ finalText: 'Synthetic words.', partialText: '', partialTokens: [], finalTokens: [{ text: 'Synthetic words.', speaker: 'S1', startMs: 0, endMs: 900 }] }));
const fixture = vi.hoisted(() => ({ data: null, error: '' }));
vi.mock('../components/recording/RecordingConversationMap.jsx', () => ({ default: ({ liveActive }) => <output data-testid="map">{String(liveActive)}</output> }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: () => null }));
vi.mock('../hooks/useSiteMeeting.js', () => ({ useSiteMeeting: () => ({ ...fixture, refresh() {} }) }));
vi.mock('../hooks/useMeetingArchive.js', () => ({ useMeetingArchive: () => ({ archive: { status: { state: 'saved' }, retry() {} }, liveAudio: { parts: 0 }, map: null, mapReady() {}, retention: 'local', ready: true,
  restored: { transcript, recording: { id: '00000000-0000-4000-8000-000000000001', startedAt: 1 }, stage: 'stopped' }, error: '', retryAudio() {} }) }));
import SitesMeetingView from './SitesMeetingView.jsx';

let root, host;
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:fixture'; static revokeObjectURL = () => {}; });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const meeting = state => ({ transcript, meeting: { state }, snapshot: { state, recording_state: 'in_progress', start_timestamp_ms: 1 } });
it.each([['not answered yet', null, '', 'false'], ['answered, in the call', meeting('joined_recording'), '', 'true'], ['ended', meeting('ended'), '', 'false'], ['interrupted', meeting('joined_recording'), 'lost', 'false']])('%s', async (_, data, error, live) => {
  Object.assign(fixture, { data, error });
  await act(async () => root.render(<MemoryRouter><SitesMeetingView id={id} /></MemoryRouter>));
  expect(host.querySelector('[data-testid="map"]')?.textContent).toBe(live);
});
