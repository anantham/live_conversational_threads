// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import PropTypes from 'prop-types';
import { afterEach, expect, it, vi } from 'vitest';
import VoiceIdentityPanel from './VoiceIdentityPanel.jsx';
import { readQualifiedVoiceSamples } from '../../services/cloud/voiceIdentity.js';
import { TAILNET_POLICY } from '../../services/tailnetEndpoint.js';
import { useVoiceIdentity } from '../../hooks/useVoiceIdentity.js';

const token = 'synthetic-test-credential';
const origin = `https://test-machine.${TAILNET_POLICY.tailnet}`;
const sample = { model_id: 'ecapa-tdnn-192', embedding: [1, ...Array(191).fill(0)], solo_seconds: 5, cohesion: 0.8 };
const transcript = { finalTokens: [{ speaker: 'tracker-1:2', text: 'A sample turn' }] };

function Harness({ recordingId = "test-conversation" }) {
  const [speakerNames, setNames] = useState({});
  return <VoiceIdentityPanel recordingId={recordingId} speakerNames={speakerNames}
    transcript={transcript} samples={{ 'tracker-1:2': sample }}
    onRename={(speaker, name) => setNames({ [speaker]: name })} />;
}

Harness.propTypes = { recordingId: PropTypes.string };
let host, root;
async function mount(component = <Harness />) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(component));
  if (host.querySelector('details')) host.querySelector('details').open = true;
}
const button = pattern => [...host.querySelectorAll('button')].find(node => pattern.test(node.textContent));
const click = async node => {
  expect(node).toBeTruthy();
  await act(async () => node.click());
};
async function input(type, value) {
  const element = host.querySelector(`input[type="${type}"]`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
afterEach(async () => { if (root) await act(async () => root.unmount()); host?.remove(); vi.unstubAllGlobals(); });

it('only matches on request, locally accepts a suggestion, and separately saves or revokes', async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json({ matches: [{ contact_id: 'test-contact', display_name: 'Example Speaker', similarity: 0.88 }] }))
    .mockResolvedValueOnce(Response.json({ detail: 'voice_differs' }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ sample_id: 'test-sample', display_name: 'Example Speaker' }))
    .mockResolvedValueOnce(Response.json({ revoked: true }));
  vi.stubGlobal('fetch', fetchMock);
  await mount();
  await input('url', origin);
  await input('password', token);
  expect(fetchMock).not.toHaveBeenCalled();
  await click(button(/Check voice matches/));
  await click(button(/Use Example Speaker/));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][0]).toBe(`${origin}/api/voice/match`);
  expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: 'error', credentials: 'omit', cache: 'no-store' });
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ model_id: sample.model_id, embedding: sample.embedding });
  await click(button(/Save voice for Example Speaker/));
  await click(button(/Save anyway/));
  expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toMatchObject({
    source_ref: 'test-conversation:tracker-1:2', contact_id: 'test-contact', allow_mismatch: true, confirmed: true,
  });
  await click(button(/Revoke saved voice sample/));
  expect(host.textContent).toContain('Voice sample revoked.');
  expect(fetchMock.mock.calls[3][0]).toBe(`${origin}/api/voice/revoke`);
});

it('never sends a token or sample to a different tailnet', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  await mount();
  await input('url', 'https://unrelated.different.ts.net');
  await input('password', token);
  expect(button(/Check voice matches/).disabled).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
});

it('accepts only qualified ECAPA samples and rejects WeSpeaker and raw Phase 1 vectors', () => {
  expect(readQualifiedVoiceSamples({
    speaker_embeddings: { model_id: sample.model_id, speakers: { 1: sample.embedding } },
    speaker_voice_samples: {
      model_id: sample.model_id, speakers: {
        1: sample, 2: { ...sample, solo_seconds: 4.99 }, 3: { ...sample, cohesion: 0.69 },
        4: { ...sample, embedding: Array(192).fill(0) }, 5: { ...sample, embedding: Array(256).fill(1) },
      },
    },
  })).toEqual([{ ...sample, speaker: '1' }]);
  expect(readQualifiedVoiceSamples({ speaker_voice_samples: {
    model_id: 'wespeaker-256', speakers: { 1: { ...sample, embedding: Array(256).fill(1) } },
  } })).toEqual([]);
});

it('does not show old or late voice samples when another recording reuses a speaker ID', async () => {
  let collect;
  function Probe({ id }) {
    const voice = useVoiceIdentity(id);
    collect = voice.collect;
    return <output>{Object.keys(voice.samples).join(',')}</output>;
  }
  Probe.propTypes = { id: PropTypes.string.isRequired };
  await mount(<Probe id="previous-recording" />);
  await act(async () => collect('previous-recording', [{ ...sample, speaker: '1' }]));
  expect(host.textContent).toBe('1');
  await act(async () => root.render(<Probe id="opened-recording" />));
  expect(host.textContent).toBe('');
  await act(async () => collect('previous-recording', [{ ...sample, speaker: '1' }]));
  expect(host.textContent).toBe('');
  await act(async () => collect('opened-recording', [{ ...sample, speaker: '1' }]));
  expect(host.textContent).toBe('1');
});

// Test intent
// - Explicit source selection alone never sends a sample or a recording ID.
// - A change invalidates prior suggestions and consent. Match and save agree.
it('binds the chosen voice source to a single recording and speaker', async () => {
  const id = 'a577a531-e427-4df1-a3a0-40c24b28925f';
  const matches = [{ contact_id: 'fixture', display_name: 'Fixture' }];
  const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ matches }))
    .mockResolvedValueOnce(Response.json({ matches }))
    .mockResolvedValueOnce(Response.json({ sample_id: 'sample', display_name: 'Fixture' }));
  vi.stubGlobal('fetch', fetchMock);
  await mount(<Harness recordingId={id} />);
  await input('url', origin);
  await input('password', token);
  const choose = async value => {
    const select = host.querySelector('select[aria-label="Voice source"]');
    await act(async () => {
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
  };
  await choose('room_mic');
  expect(fetchMock).not.toHaveBeenCalled();
  await click(button(/Check voice matches/));
  await click(button(/Use Fixture/));
  await choose('phone_recorder');
  expect(button(/Use Fixture|Save voice for Fixture/)).toBeUndefined();
  await click(button(/Check voice matches/));
  await click(button(/Use Fixture/));
  await click(button(/Save voice for Fixture/));
  const bodies = fetchMock.mock.calls.map(([, request]) => JSON.parse(request.body));
  expect(bodies[0].capture.context).toBe('room_mic');
  expect(bodies[1].capture).toEqual({ recording_id: id, app: 'threads', context: 'phone_recorder' });
  expect(bodies[2]).toMatchObject({ capture: bodies[1].capture, source_ref: id + ':tracker-1:2', confirmed: true });
});
