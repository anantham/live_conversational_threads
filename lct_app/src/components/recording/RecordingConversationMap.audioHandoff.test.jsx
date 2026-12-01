// Test intent: tests/intent/map-view-download-audio.md. Which pages say their maps come from audio.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRecordingThreads } from '../../services/cloud/recordingThreads.js';
import { generatedMapHasAudio, readGeneratedMap, releaseGeneratedMap, stageGeneratedMap } from '../../services/cloud/generatedMapHandoff.js';
import RecordingConversationMap from './RecordingConversationMap.jsx';

const source = { recordingId: '00000000-0000-4000-8000-0000000000aa', startedAt: 1, complete: true, finalTokens: [{ text: 'Hello there.', speaker: 'S1', startMs: 0, endMs: 900 }] };
const { bundle } = createRecordingThreads({ ...source, graph: { nodes: [{ id: 'm', semantic_level: 1, semantic_type: 'chunk', node_name: 'Moment', source_ref: { utterance_ids: ['utterance-0001'] } }], edges: [] } });
let root, host, location;
function Probe() { location = useLocation(); return null; }
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = () => 'blob:map'; static revokeObjectURL = () => {}; });
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404, headers: { 'content-type': 'application/json' } })));
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it.each([[{}, false], [{ hasAudio: true }, true], [{ hasAudio: false }, false]])('with %o, Explore map hands over audio=%s and nothing but the opaque id to history', async (props, audio) => {
  await act(async () => root.render(<MemoryRouter><Probe /><RecordingConversationMap source={source} savedBundle={bundle} saving={false} onPrivateSave={() => {}} onGeneratingChange={() => {}} {...props} /></MemoryRouter>));
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Explore map').click());
  expect(location.state).toEqual({ remember: false, generatedMapId: expect.any(String) });
  expect(readGeneratedMap(location.state.generatedMapId)).toEqual(bundle);
  expect(generatedMapHasAudio(location.state.generatedMapId)).toBe(audio);
});

it('the flag belongs to one staged map: not another id, a missing id, a later map, or after release', () => {
  const first = stageGeneratedMap(bundle, { audio: true });
  expect(generatedMapHasAudio(first)).toBe(true);
  for (const id of ['other', undefined, null]) expect(generatedMapHasAudio(id)).toBe(false);
  const second = stageGeneratedMap(bundle);
  expect([generatedMapHasAudio(first), generatedMapHasAudio(second)]).toEqual([false, false]);
  const third = stageGeneratedMap(bundle, { audio: true }); releaseGeneratedMap(third);
  expect(generatedMapHasAudio(third)).toBe(false);
});
