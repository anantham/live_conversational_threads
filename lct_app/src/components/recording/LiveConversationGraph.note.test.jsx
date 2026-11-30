// Test intent: tests/intent/note-to-audio.md. All words are synthetic.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import LiveConversationGraph from './LiveConversationGraph';

let graph;
vi.mock('../MinimalGraph.jsx', () => ({ default: props => { graph = props; return null; } }));
const said = (id, text, at, speaker_id = 'S1') => ({ id, text, speaker_id, timestamp_start: at, timestamp_end: at + 4 });
const bundle = { edges: [], conversation_threads: [{ id: 't', title: 'Rain thread', steps: [{ moment_id: 'n' }] }],
  utterances: [said('u1', 'Rain barrels.', 65), said('u2', 'Something else.', 70), said('u3', 'Back to the barrels.', 300)],
  graph_data: [{ id: 'n', semantic_level: 5, node_name: 'Rain', summary: 'Rainwater.', source_ref: { utterance_ids: ['u1', 'u3'] } }] };
let host, root;
beforeEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const render = props => act(() => root.render(<LiveConversationGraph bundle={bundle} transcriptVisible recording {...props} />));
const button = name => [...host.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(name));
const click = name => act(() => button(name).click());
const idea = () => host.querySelector('[aria-label="Selected idea"]');
const rows = () => [...idea().querySelectorAll('li')].map(li => li.textContent);

it('a visit opens the note at that visit, another visit at that one, and closing forgets it', () => {
  render();
  expect(idea()).toBeNull();
  click('01:05'); expect(rows()).toEqual(['1:05 · Speaker S1Rain barrels.']);
  click('05:00'); expect(rows()).toEqual(['5:00 · Speaker S1Back to the barrels.']);
  click('Close idea'); expect(idea()).toBeNull();
});

it('the graph opens a whole note, closes it when it is pressed again, and a thread opens a whole note too', () => {
  render();
  click('01:05'); expect(rows()).toHaveLength(1);
  click('Graph view');
  act(() => graph.setSelectedNode(prev => (prev === 'n' ? null : 'n'))); expect(idea()).toBeNull();
  act(() => graph.setSelectedNode(prev => (prev === 'n' ? null : 'n'))); expect(rows()).toHaveLength(2);
  act(() => graph.setSelectedNode(null)); expect(idea()).toBeNull();
  click('Rain'); expect(rows()).toHaveLength(2);
});

it('passes on the audio, the reason not to play, the names and the way to the transcript', () => {
  const onShowInTranscript = vi.fn();
  const audio = { segments: [{ number: 1, blob: new Blob(['x']), mimeType: 'audio/webm', complete: true }] };
  const named = { ...bundle, utterances: bundle.utterances.map(u => ({ ...u, speaker_name: 'Mirela' })) };
  render({ bundle: named, audio, onShowInTranscript });
  click('01:05');
  expect(rows()).toEqual(['1:05 · MirelaRain barrels.']);
  expect(idea().querySelector('[aria-label="Play from 1:05"]')).not.toBeNull();
  click('1:05 · Mirela'); expect(onShowInTranscript).toHaveBeenCalledWith({ start: 65, end: 69 });
  render({ bundle: named, audio, playbackBlocked: 'Pause to listen.' });
  expect(idea().textContent).toContain('Pause to listen.');
  expect(idea().querySelector('[aria-label="Play from 1:05"]')).toBeNull();
});
