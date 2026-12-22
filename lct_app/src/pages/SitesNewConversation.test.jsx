// Test Intent: tests/intent/recording-consent-once.md, tests/intent/sites-soniox.md, sites-recording-transcript.md, sites-private-retention.md, sites-recording-map.md, sites-compact-recording.md and sites-recording-layout.md, sites-live-workspace.md; synthetic audio/tokens only.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// Pin the build default so the default M5 address does not depend on a developer's VITE_STT_EDGE_URL.
vi.hoisted(() => { vi.stubEnv('VITE_STT_EDGE_URL', 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions'); });
const fixture = vi.hoisted(() => ({ sessions: [], restored: null, waitingForMic: false, voiceState: null, failStart: '' }));
// The real indicator is tested on its own; this stand-in reports the voice state a test chooses and
// shows which provider the page asked it to describe.
vi.mock('../components/recording/ConversationServiceStatus.jsx', async () => {
  const { useEffect } = await import('react');
  return { default: function ServiceStatusStub({ onVoiceState, voiceService, watchSoniox }) { useEffect(() => { fixture.report = onVoiceState; if (fixture.voiceState) onVoiceState?.(fixture.voiceState); }, [onVoiceState]); return <div aria-label="Service status" data-voice-service={voiceService} data-watch-soniox={String(Boolean(watchSoniox))} />; } };
});
vi.mock('../services/cloud/localConversationStore.js', () => ({ readLocalConversation: async () => fixture.restored, saveLocalConversation: async (...args) => fixture.write?.(...args) }));
vi.mock('../components/MinimalGraph.jsx', () => ({ default: ({ graphData }) => <div aria-label="Rendered graph">{graphData.map(n => <span key={n.id}>{n.node_name}</span>)}</div> }));
vi.mock('../services/cloud/recordingSession.js', () => ({ RecordingSession: class {
  constructor(callbacks) { this.callbacks = callbacks; fixture.sessions.push(this); this.cancelled = false; this.stops = 0; }
  async start(options) {
    this.options = options;
    // recordingSession.js: a failed start reports the error stage and the failure, then rejects.
    if (fixture.failStart) { const failure = new Error(fixture.failStart); this.callbacks.onStage({ stage: 'error', message: failure.message, startedAt: Date.now() }); this.callbacks.onFailure?.(failure); throw failure; }
    this.callbacks.onStage(fixture.waitingForMic
      ? { stage: 'microphone', message: 'Waiting for microphone access.', startedAt: Date.now() }
      : { stage: 'recording', message: options.transcribe ? 'Recording and transcribing.' : 'Recording locally.', startedAt: Date.now() });
  }
  async stop() {
    this.stops += 1;
    if (fixture.waitingForMic) { this.cancel(); return; } // recordingSession.js: stop() during setup cancels
    this.callbacks.onAudio({ blob: new Blob(['synthetic audio'], { type: 'audio/webm' }), mimeType: 'audio/webm', complete: true }); this.callbacks.onStage({ stage: 'stopped', message: 'Recording complete.', startedAt: Date.now() }); }
  cancel() {
    this.cancelled = true;
    if (fixture.waitingForMic) this.callbacks.onStage({ stage: 'cancelled', message: 'Recording canceled.', startedAt: Date.now() });
  }
} }));
import SitesNewConversation from './SitesNewConversation.jsx';
import { createRecordingThreads } from '../services/cloud/recordingThreads.js';
import { generatedMapHasAudio, readGeneratedMap } from '../services/cloud/generatedMapHandoff.js';
import { MAP_CLIENT_DEADLINE_MS } from '../services/cloud/generationDeadlines.js';
import { SitesRuntimeContext } from '../contexts/SitesRuntimeContext';

let root, container, transcribe, privateUploads, generation, createURL, revokeURL;
const dialogMethods = Object.fromEntries(['showModal', 'close'].map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]));
const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
function generated(source) {
  return createRecordingThreads({ ...source, graph: { metadata: { conversation_title: 'Synthetic generated recording' }, nodes: [
    { id: 'synthetic-moment', semantic_level: 1, semantic_type: 'chunk', node_name: 'Synthetic recorded moment',
      source_ref: { utterance_ids: ['utterance-0001'] }, source_excerpt: 'Hello there.' },
  ], edges: [] } });
}
function LocationProbe() { return <output data-testid="location">{JSON.stringify(useLocation().state)}</output>; }
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true; fixture.sessions = []; fixture.restored = null; fixture.waitingForMic = false; fixture.voiceState = null; fixture.failStart = ''; fixture.write = null; transcribe = false; privateUploads = false; generation = false;
  localStorage.clear(); createURL = vi.fn(() => 'blob:synthetic-audio'); revokeURL = vi.fn();
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: vi.fn(function () { this.open = true; }) });
  Object.defineProperty(HTMLDialogElement.prototype, 'close', { configurable: true, value: vi.fn(function () { this.open = false; }) });
  const NativeURL = globalThis.URL;
  vi.stubGlobal('URL', class extends NativeURL { static createObjectURL = createURL; static revokeObjectURL = revokeURL; });
  window.history.replaceState(null, '', '/new?autostart=true');
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn() } }); vi.stubGlobal('MediaRecorder', class {});
  vi.stubGlobal('fetch', vi.fn(async (path, options) => ['/api/cloud/openrouter/status', '/api/cloud/gemini/status', '/api/cloud/anthropic/status'].includes(path) ? jsonResponse({ backend: path.split('/')[3], enabled: generation, available: generation,
    configured: generation, schema_ready: generation, audience: 'public', model: 'fixture/model', provider: 'Fixture provider' })
    : ['/api/cloud/openrouter/generate', '/api/cloud/gemini/generate', '/api/cloud/anthropic/generate'].includes(path) ? jsonResponse({ request_id: '00000000-0000-4000-8000-000000000001', artifact: generated(JSON.parse(options.body).source).bundle })
    : new Response(JSON.stringify(path.includes('soniox')
    ? { enabled: transcribe, audience: 'public', max_session_seconds: 300 }
    : { enabled: true, configured: true, synthetic_only: !privateUploads }), { status: 200 })));
  container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container);
});
afterEach(async () => {
  if (root) await act(async () => root.unmount()); container?.remove();
  for (const [name, descriptor] of Object.entries(dialogMethods)) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
    else delete HTMLDialogElement.prototype[name];
  }
  vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers();
});
const button = name => [...container.querySelectorAll('button')].find(element => (element.getAttribute('aria-label') || element.textContent) === name);
async function click(name) { await act(async () => button(name).click()); }
async function mount(browser = false) {
  const Router = browser ? BrowserRouter : MemoryRouter;
  await act(async () => root.render(<Router {...(browser ? {} : { initialEntries: ['/new?autostart=true'] })}><SitesNewConversation /><LocationProbe /></Router>));
}
async function consent() { await act(async () => container.querySelector('dialog input[type=checkbox]').click()); }
const transcriptionSwitch = () => container.querySelector('input[role=switch]');
async function chooseTranscription(enabled) {
  if (transcriptionSwitch().checked !== enabled) {
    await click('More options'); await click('Settings');
    await act(async () => transcriptionSwitch().click()); await click('Close tools');
  }
}
// The first recording to a destination goes through the dialog. `agreed: true` is for a later one, which
// must start without it.
async function record(name = 'Record audio locally', { agreed = false } = {}) {
  const enabled = name === 'Record and transcribe';
  await chooseTranscription(enabled); await click('Start session');
  if (agreed) { expect(container.querySelector('dialog')).toBeNull(); return; }
  await consent(); await click(enabled ? 'Start transcription' : 'Start recording');
}
const agreed = () => JSON.parse(localStorage.getItem('lct.recording_consent.v1'));
const destination = () => container.querySelector('#recording-consent-destination').textContent;
const M5_HOST = 'adityas-macbook-pro.tail4741ad.ts.net:5443';
const TO_M5 = `Audio goes to your M5 Tailnet speech server at ${M5_HOST} for live transcription.`;
const TO_M5_OR_SONIOX = `Audio goes to your M5 Tailnet speech server at ${M5_HOST} for live transcription, or to Soniox if that server cannot be reached.`;
const shownVoiceService = () => container.querySelector('[aria-label="Service status"]').dataset.voiceService;
function sitesRuntime(speech, m5TailnetUrl = '') {
  return { credentialsReady: true, keys: {}, preferences: { speech, map: ['openrouter'], models: {}, mapChain: [{ backend: 'openrouter', model: '' }], guidance: '', m5TailnetUrl } };
}
async function mountSites(runtime) {
  await act(async () => root.render(<MemoryRouter initialEntries={['/new']}><SitesRuntimeContext.Provider value={runtime}><SitesNewConversation /><LocationProbe /></SitesRuntimeContext.Provider></MemoryRouter>));
}
const transcript = {
  finalText: 'Hello there. Again.', partialText: ' provisional',
  finalTokens: [
    { text: 'Hello there.', speaker: 'S1', startMs: 1250, endMs: 2250 },
    { text: ' Again.', speaker: 'S2', startMs: 2500, endMs: 3000 },
  ],
  partialTokens: [{ text: ' provisional', speaker: 'S2', startMs: 3100, endMs: null }],
};
async function deliverTranscript(value = transcript) {
  await act(async () => fixture.sessions.at(-1).callbacks.onTranscript(value));
}
async function failWithoutAudio() {
  await act(async () => fixture.sessions.at(-1).callbacks.onStage({ stage: 'error', message: 'Capture failed.', startedAt: Date.now() }));
}
function transcriptJSON() { return JSON.parse(container.querySelector('#recording-transcript-json').value); }
function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

describe('Sites recording page', () => {
  it('uses one Start control for the selected mode without capturing or transmitting on a switch change', async () => {
    transcribe = true; await mount();
    expect(transcriptionSwitch().checked).toBe(true);
    expect(container.querySelector('footer').contains(transcriptionSwitch())).toBe(false);
    const status = [...container.querySelectorAll('[role=status]')].find(node => node.textContent.includes('Audio and maps save automatically'));
    expect(status.closest('[aria-label="Conversation tools"]')).toBeTruthy();
    expect(status.querySelector('a').getAttribute('href')).toBe('/browse');
    expect(transcriptionSwitch().closest('[aria-label="Conversation tools"]')).toBeTruthy();
    expect(container.querySelectorAll('[aria-label="Start session"]')).toHaveLength(1);
    expect(container.textContent).toContain('Audio + live transcript');
    await chooseTranscription(false);
    expect(container.textContent).toContain('Audio only');
    expect(fixture.sessions).toHaveLength(0);
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(fetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
    await click('Start session');
    expect(container.querySelector('dialog').textContent).not.toContain('Soniox');
    await click('Cancel');
    expect(transcriptionSwitch().checked).toBe(false);
    await chooseTranscription(true); await click('Start session');
    expect(container.querySelector('dialog').textContent).toContain('Audio goes to Soniox for live transcription.');
    expect(transcriptionSwitch().disabled).toBe(true);
    expect(fixture.sessions).toHaveLength(0);
    await consent(); await click('Start transcription');
    expect(fixture.sessions[0].options.transcribe).toBe(true);
    expect(transcriptionSwitch().disabled).toBe(true);
    expect(button('Start session')).toBeUndefined();
    expect(document.activeElement).toBe(button('Stop recording'));
  });

  it('refuses unavailable selected transcription and keeps an explicit audio-only choice after recovery', async () => {
    transcribe = true; await mount();
    await click('Start session'); await click('Cancel');
    transcribe = false; await click('Check connections');
    expect(transcriptionSwitch().checked).toBe(true);
    expect(transcriptionSwitch().disabled).toBe(false);
    expect(button('Start session').disabled).toBe(true);
    expect(container.textContent).toContain('Turn it off in Settings to record audio only. Audio only stops by itself after 5 minutes at most.');
    await click('Start session');
    expect(container.querySelector('dialog')).toBeNull();
    expect(fixture.sessions).toHaveLength(0);
    await chooseTranscription(false);
    expect(button('Start session').disabled).toBe(false);
    transcribe = true; await click('Check connections');
    expect(transcriptionSwitch().checked).toBe(false);
    await click('Start session'); await consent(); await click('Start recording');
    expect(fixture.sessions[0].options.transcribe).toBe(false);
  });

  it('keeps consent and selected mode fixed when setup completes after opening the audio-only dialog', async () => {
    let finish;
    fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await mount();
    expect(transcriptionSwitch().checked).toBe(false);
    await click('Start session');
    await act(async () => finish(jsonResponse({ enabled: true, audience: 'public', max_session_seconds: 300 })));
    expect(transcriptionSwitch().checked).toBe(false);
    expect(container.querySelector('dialog').textContent).not.toContain('Soniox');
    await consent(); await click('Start recording');
    expect(fixture.sessions[0].options.transcribe).toBe(false);
  });

  it('keeps the recording toolbar outside the scrolling canvas across idle, capture and local results', async () => {
    await mount();
    const canvas = container.querySelector('[aria-label="Conversation canvas"]');
    const controls = container.querySelector('[aria-label="Recording controls"]');
    expect(canvas).toBeTruthy();
    expect(canvas.tabIndex).toBe(0);
    expect(canvas.contains(controls)).toBe(false);
    expect(container.querySelector('footer').contains(controls)).toBe(true);
    expect(canvas.textContent).not.toContain('Start recording below');
    expect(controls.textContent).toContain('Start');
    expect(button('Start session').querySelector('svg')).toBeTruthy();
    expect(container.querySelector('h1').textContent).toBe('New conversation');
    await record();
    expect(container.querySelector('footer').contains(button('Stop recording'))).toBe(true);
    expect(canvas.textContent).not.toContain('Your threads will take shape here');
    expect(canvas.textContent).not.toContain('Set up live map');
    await click('Stop recording');
    expect(canvas.contains(container.querySelector('audio'))).toBe(true);
    expect(canvas.contains(container.querySelector('a[download$=".webm"]'))).toBe(true);
    expect(container.querySelector('footer').contains(button('Start session'))).toBe(true);
    expect(container.querySelector('dialog')).toBeNull();
  });

  it('keeps stalled setup and recovery within the scrolling canvas, outside the control bar', async () => {
    vi.useFakeTimers(); fetch.mockImplementation(() => new Promise(() => {})); await mount();
    const canvas = container.querySelector('[aria-label="Conversation canvas"]');
    const footer = container.querySelector('footer');
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(canvas.textContent).toContain('2 s elapsed');
    expect(canvas.contains(button('Cancel connection check'))).toBe(true);
    expect(footer.textContent).not.toContain('Time remaining unknown');
    expect(footer.textContent).not.toContain('Live transcription is not available');
    await click('Cancel connection check');
    expect(canvas.contains(button('Check connections'))).toBe(true);
    expect(button('Check connections').closest('details')).toBeNull();
    expect(footer.contains(button('Start session'))).toBe(true);
  });

  it('opens publicly without auto microphone/start or legacy backend requests', async () => {
    await mount();
    expect(container.textContent).not.toContain('without signing in');
    expect(container.textContent).not.toContain('Nothing is published automatically');
    expect(button('Start session').disabled).toBe(false);
    expect(transcriptionSwitch().checked).toBe(false);
    expect(transcriptionSwitch().disabled).toBe(true);
    expect(container.querySelectorAll('[aria-label="Start session"]')).toHaveLength(1);
    expect(button('Check connections').closest('details')).toBeNull();
    expect(fixture.sessions).toHaveLength(0);
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['/api/cloud/soniox/status', '/api/cloud/files/status']);
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
  });

  it('asks for fresh local permission only on Record, and cancelling or Escape never starts capture', async () => {
    await mount();
    expect(container.querySelector('dialog')).toBeNull();
    button('Start session').focus(); await click('Start session');
    expect(container.querySelector('dialog').open).toBe(true);
    expect(container.querySelector('dialog').textContent).not.toContain('Nothing is published automatically');
    expect(document.activeElement).toBe(container.querySelector('dialog input'));
    expect(container.querySelector('dialog').textContent).not.toContain('Soniox');
    expect(button('Start recording').disabled).toBe(true);
    await click('Start recording'); expect(fixture.sessions).toHaveLength(0);
    await consent(); await click('Cancel');
    expect(container.querySelector('dialog')).toBeNull();
    expect(document.activeElement).toBe(button('Start session'));
    // Ticking the box and cancelling agrees to nothing.
    expect(agreed()).toBeNull();
    await click('Start session');
    expect(container.querySelector('dialog input').checked).toBe(false);
    await act(async () => container.querySelector('dialog').dispatchEvent(new Event('cancel', { cancelable: true })));
    expect(container.querySelector('dialog')).toBeNull(); expect(fixture.sessions).toHaveLength(0);
    expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
    expect(fetch.mock.calls.map(call => call[1]?.method).filter(Boolean)).not.toContain('POST');
  });

  it('says in one sentence where the audio goes, and keeps limits and storage behind a disclosure', async () => {
    await mount(); await click('Start session');
    const dialog = container.querySelector('dialog');
    expect(dialog.querySelector('#recording-consent-destination').textContent).toBe('Audio stays in this browser. Nothing is sent for transcription.');
    expect(dialog.getAttribute('aria-describedby')).toBe('recording-consent-destination recording-consent-limit');
    expect(dialog.querySelector('#recording-consent-limit').textContent).toBe('The recording stops by itself after at most 5 minutes or 2 MiB of audio.');
    expect(dialog.querySelectorAll('input[type=checkbox]')).toHaveLength(1);
    expect(dialog.querySelector('label').textContent).toBe('I will only record people who have agreed to this.');
    expect(dialog.textContent).toContain('You are asked once in this browser, and again if the destination changes.');
    // The detail is still there, one step away, and closed until asked for.
    const details = dialog.querySelector('details');
    expect(details.open).toBe(false);
    expect(details.querySelector('summary').textContent).toBe('Limits and storage');
    expect(details.textContent).toContain('5 minutes or 2 MiB');
    expect(details.textContent).toContain('save automatically in this browser');
    expect([...dialog.querySelectorAll('p')].filter(node => !details.contains(node))).toHaveLength(3);
    expect(dialog.querySelector('a[href="/privacy"]').textContent).toBe('Privacy and data use');
  });

  it('asks once, then starts the next recording directly; replacing unsaved audio still asks first', async () => {
    await mount();
    expect(agreed()).toBeNull();
    await record();
    expect(agreed()).toMatchObject({ version: 1, recipients: [] });
    expect(localStorage.getItem('lct.recording_intro.v1')).toBeNull();
    expect(container.querySelector('dialog')).toBeNull();
    expect(transcriptionSwitch().disabled).toBe(true);
    expect(button('Start session')).toBeUndefined();
    expect(button('Cancel session')).toBeUndefined();
    expect(document.activeElement).toBe(button('Stop recording'));
    expect(container.textContent).not.toContain('Live transcription is not available yet');
    await click('Stop recording');
    // Declining the replace warning keeps the audio and starts nothing.
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    await click('Start session');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(container.querySelector('dialog')).toBeNull();
    expect(container.querySelector('audio').getAttribute('src')).toBe('blob:synthetic-audio');
    expect(fixture.sessions).toHaveLength(1);
    // Accepting it starts the second recording with no dialog.
    await record('Record audio locally', { agreed: true });
    expect(fixture.sessions).toHaveLength(2);
    expect(fixture.sessions[1].options.transcribe).toBe(false);
  });

  it('starts one session when Start is pressed twice with consent already given', async () => {
    await mount(); await record(); await click('Stop recording');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const start = button('Start session');
    await act(async () => { start.click(); start.click(); });
    expect(fixture.sessions).toHaveLength(2);
    expect(fixture.sessions[1].cancelled).toBe(false);
  });

  it('does not treat the old "introduction seen" flag or an audio-only agreement as agreement to send audio to Soniox', async () => {
    transcribe = true; localStorage.setItem('lct.recording_intro.v1', 'seen'); await mount();
    await record('Record audio locally'); await click('Stop recording');
    expect(agreed().recipients).toEqual([]);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await chooseTranscription(true); await click('Start session');
    expect(container.querySelector('dialog').textContent).toContain('Audio goes to Soniox for live transcription.');
    expect(container.querySelector('dialog details').textContent).toContain('The Soniox connection stops within 300 seconds');
    expect(container.querySelector('dialog input').checked).toBe(false);
    expect(button('Start transcription').disabled).toBe(true); expect(fixture.sessions).toHaveLength(1);
    await consent(); await click('Start transcription');
    expect(fixture.sessions[1].options.transcribe).toBe(true);
    expect(agreed().recipients).toEqual(['soniox']);
    // Agreed to Soniox: the next Soniox recording, and an audio-only one, start directly.
    await click('Stop recording');
    await record('Record and transcribe', { agreed: true });
    expect(fixture.sessions[2].options.transcribe).toBe(true);
    await click('Stop recording');
    await record('Record audio locally', { agreed: true });
    expect(fixture.sessions[3].options.transcribe).toBe(false);
  });

  it('asks again when the stored agreement is unreadable or from an older wording', async () => {
    for (const stored of ['not json', JSON.stringify({ version: 0, recipients: [] }), JSON.stringify({ version: 1 })]) {
      localStorage.setItem('lct.recording_consent.v1', stored);
      await mount(); await click('Start session');
      expect(container.querySelector('dialog')).toBeTruthy();
      expect(fixture.sessions).toHaveLength(0);
      await click('Cancel');
    }
  });

  it('keeps Stop focused while recording finalizes and offers no cancel', async () => {
    await mount(); await record();
    await act(async () => fixture.sessions[0].callbacks.onStage({ stage: 'finalizing', message: 'Finalizing recording.', startedAt: Date.now() }));
    expect(button('Stop recording').disabled).toBe(false);
    expect(document.activeElement).toBe(button('Stop recording'));
    expect(button('Cancel session')).toBeUndefined();
    expect(container.textContent).toContain('Finalizing recording.');
    // Finalizing (after Stop) stays visible: on the M5 it can take a while.
    const visible = [...container.querySelectorAll('[role=status]')].filter(node => !node.classList.contains('sr-only')).map(node => node.textContent);
    expect(visible).toContain('Finalizing recording.');
  });

  // #267 (quieter recording screen), merged with the consent dialog kept (owner, 2026-11-29).
  it('shows only the controls while recording: one Stop, no Cancel, no visible status or timer text', async () => {
    await mount(); await record();
    expect(button('Stop recording')).toBeTruthy();
    expect(button('Pause recording')).toBeTruthy();
    expect(button('Cancel session')).toBeUndefined();
    expect(container.textContent).not.toContain('Keep this tab open');
    const visible = [...container.querySelectorAll('[role=status]')].filter(node => !node.classList.contains('sr-only') && /Recording|elapsed/.test(node.textContent));
    expect(visible.map(node => node.textContent)).toEqual([]);
    const announced = [...container.querySelectorAll('[role=status].sr-only')].map(node => node.textContent).join(' ');
    expect(announced).toContain('Recording locally');
    expect(container.textContent).not.toMatch(/\d+ s elapsed/);
  });

  // Owner, 2026-11-30: "Opened from this device. Your microphone is off." comes off the screen. It stays a
  // screen-reader announcement, like the status while recording. Everything else in that place still shows.
  describe('opening a saved conversation', () => {
    const OPENED = 'Opened from this device. Your microphone is off.';
    const lines = visible => [...container.querySelectorAll('[aria-label="Conversation canvas"] [role=status], [role=alert]')]
      .filter(node => !node.closest('[aria-label="Conversation tools"], [hidden], [aria-hidden="true"], [aria-live="off"]') && Boolean(node.closest('.sr-only')) !== visible)
      .map(node => node.textContent).filter(Boolean);
    // Everything that is drawn outside the panels, whatever element or role it is in.
    const seen = () => { const page = container.querySelector('main').cloneNode(true); page.querySelectorAll('.sr-only, [hidden], aside').forEach(node => node.remove()); return page.textContent; };
    async function open(extra = {}) {
      const id = 'synthetic-restored';
      fixture.restored = { id, version: 1, recording: { id, startedAt: 1, transcribe: true, retention: 'local' }, transcript, map: null, audio: null, stage: 'stopped', updatedAt: 1, segments: [], ...extra };
      window.history.replaceState(null, '', `/new?local=${id}`); await mount(true);
    }

    // A recording whose page closed before Stop was saved in one of the other stages.
    it.each([
      ...['stopped', 'recording', 'paused', 'finalizing', 'error', 'cancelled'].map(stage => [`saved as ${stage}`, () => ({ stage })]),
      ['with a map', () => ({ map: generated({ recordingId: 'synthetic-restored', startedAt: 1, finalTokens: transcript.finalTokens, complete: true }).bundle })],
    ])('adds no line to the screen, and announces it (%s)', async (_name, extra) => {
      await open(extra());
      expect(seen()).toContain('Hello there.');
      expect(seen()).not.toContain('Opened from this device');
      expect(seen()).toContain('Live transcription is not available yet.'); // its neighbour in that place
      expect(lines(true)).toEqual([]);
      expect(lines(false)).toEqual([OPENED]);
      // What the line said about the microphone is true: nothing was opened.
      expect(fixture.sessions).toEqual([]); expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
      expect(button('Start session').disabled).toBe(false);
    });

    it('still shows that a saved map could not be read', async () => {
      await open({ mapUnreadable: true });
      expect(lines(true)).toEqual(['Your audio and transcript are available. This saved map could not be read; its stored copy has not been changed. You can generate another map.']);
    });

    it('still shows a slow connection check, and drops back to nothing when it ends', async () => {
      vi.useFakeTimers(); fetch.mockImplementation(() => new Promise(() => {}));
      await open(); expect(lines(true)).toEqual([]);
      await act(async () => vi.advanceTimersByTimeAsync(2000));
      expect(lines(true)).toEqual(['Checking connections']);
      fetch.mockImplementation(async () => new Response(JSON.stringify({ enabled: true, synthetic_only: true })));
      await click('Cancel connection check'); await click('Check connections');
      await act(async () => vi.advanceTimersByTimeAsync(50));
      expect(lines(true)).toEqual([]); expect(lines(false)).toEqual([OPENED]);
    });

    it('still shows a private save of the opened audio', async () => {
      privateUploads = true;
      const blob = new Blob(['synthetic audio'], { type: 'audio/webm' });
      await open({ audio: { blob, mimeType: 'audio/webm', complete: true, segments: [{ number: 1, blob, mimeType: 'audio/webm', complete: true }] } });
      fetch.mockImplementationOnce(() => new Promise(() => {}));
      await click('Save audio privately');
      expect(lines(true)).toEqual(['Saving audio to your private files']);
      await click('Cancel private save');
      expect(lines(true)).toEqual([expect.stringMatching(/^Saving stopped or timed out/)]);
      expect(lines(false)).toEqual([OPENED]);
    });

    // An audio-only recording, or one cut off before its first word, has nothing on the canvas. Without the line
    // it looked like a new, empty page, so what it does hold opens: its audio, in Files.
    describe('with audio and nothing on the canvas', () => {
      const blob = new Blob(['synthetic audio'], { type: 'audio/webm' });
      const audio = complete => ({ blob, mimeType: 'audio/webm', complete, segments: [{ number: 1, blob, mimeType: 'audio/webm', complete }] });
      const wordless = { finalText: '', partialText: '', finalTokens: [], partialTokens: [] };
      const tools = () => container.querySelector('[aria-label="Conversation tools"]');
      const shownPanel = () => (tools().hidden ? null : [...tools().children].find(node => node.tagName === 'DIV' && !node.hidden));
      const recordingOf = transcribe => ({ id: 'synthetic-restored', startedAt: 1, transcribe, retention: 'local' });

      it.each([
        ['an audio-only recording', false, 'stopped', 'Captured audio preserved.'],
        ['an audio-only recording cut off', false, 'recording', 'Partial audio preserved.'],
        ['a transcribed recording cut off before its first word', true, 'recording', 'Partial audio preserved.'],
      ])('opens its files for %s', async (_name, transcribe, stage, sentence) => {
        await open({ recording: recordingOf(transcribe), transcript: wordless, audio: audio(stage === 'stopped'), stage });
        expect(shownPanel().querySelector('audio')).toBeTruthy();
        expect(shownPanel().textContent).toContain(sentence);
        // One that was cut off can be resumed (tests/intent/pause-and-resume.md), and says what is saved instead.
        if (stage === 'stopped') { expect(lines(true)).toEqual([]); expect(lines(false)).toEqual([OPENED]); }
        else { expect(container.textContent).toMatch(/Interrupted · \d+:\d\d saved/); expect(container.textContent).not.toContain(OPENED); expect(button('Resume recording')).toBeTruthy(); }
        await click('Close tools'); expect(shownPanel()).toBeNull();
      });

      it.each([
        ['words', { transcript: { ...transcript, partialText: '', partialTokens: [] }, audio: audio(true) }],
        ['words still being confirmed', { transcript: { ...wordless, partialText: 'Hello', partialTokens: [{ text: 'Hello', speaker: 'S1', startMs: 0, endMs: null }] }, audio: audio(true) }],
        ['a map', { transcript: wordless, audio: audio(true), map: { graph_data: [], utterances: [] } }],
        ['no audio', { transcript: wordless, audio: null }],
      ])('leaves the panel closed for a recording with %s', async (_name, extra) => {
        await open(extra);
        expect(shownPanel()).toBeNull();
        expect(lines(true)).toEqual([]); expect(lines(false)).toEqual([OPENED]);
      });

      // Reading a long recording takes a moment, and the page can be used meanwhile.
      it.each([['Settings', 'Settings'], ['AI map', 'AI map']])('leaves %s open when it was opened while the recording was being read', async (_name, heading) => {
        let read;
        fixture.restored = new Promise(resolve => { read = resolve; });
        window.history.replaceState(null, '', '/new?local=synthetic-restored'); await mount(true);
        expect(container.textContent).toContain('Opening saved conversation');
        if (heading === 'Settings') await click('More options');
        await click(heading);
        const chosen = shownPanel();
        await act(async () => { read({ id: 'synthetic-restored', version: 1, recording: recordingOf(false), transcript: wordless, map: null, audio: audio(true), stage: 'stopped', updatedAt: 1, segments: [] }); await Promise.resolve(); });
        expect(container.textContent).not.toContain('Opening saved conversation');
        expect(shownPanel()).toBe(chosen); expect(shownPanel().querySelector('audio')).toBeNull();
      });

      it.each([
        ['Settings, closed with Close tools', async () => { await click('More options'); await click('Settings'); await click('Close tools'); }],
        ['AI map, closed with its own button', async () => { await click('AI map'); await click('AI map'); }],
      ])('opens nothing when a panel was opened and closed while the recording was being read: %s', async (_name, openAndClose) => {
        let read;
        fixture.restored = new Promise(resolve => { read = resolve; });
        window.history.replaceState(null, '', '/new?local=synthetic-restored'); await mount(true);
        await openAndClose(); expect(shownPanel()).toBeNull();
        await act(async () => { read({ id: 'synthetic-restored', version: 1, recording: recordingOf(false), transcript: wordless, map: null, audio: audio(true), stage: 'stopped', updatedAt: 1, segments: [] }); await Promise.resolve(); });
        expect(container.textContent).not.toContain('Opening saved conversation');
        expect(shownPanel()).toBeNull();
      });

      it('closes the files again when a new recording starts', async () => {
        await open({ recording: recordingOf(false), transcript: wordless, audio: audio(true) });
        expect(shownPanel()).toBeTruthy();
        await record();
        expect(shownPanel()).toBeNull();
      });
    });

    it('shows what the next recording says once it ends', async () => {
      await open(); await record(); expect(lines(true)).toEqual([]);
      await click('Stop recording');
      expect(lines(true)).toEqual(['Recording complete.']);
      expect(container.textContent).not.toContain(OPENED);
    });

    it.each([['finalizing', 'Finalizing recording.'], ['error', 'Capture failed.'], ['cancelled', 'Recording canceled.']])('shows the next recording\'s line while it is %s', async (stage, message) => {
      await open(); await record();
      await act(async () => fixture.sessions.at(-1).callbacks.onStage({ stage, message, startedAt: Date.now() }));
      expect(lines(true)).toContain(message);
    });

    it('shows the line after Pause and Stop', async () => {
      await open(); await record(); await click('Pause recording'); expect(lines(true)).toEqual([]);
      await click('Stop recording');
      expect(lines(true)).toEqual(['Conversation complete.']);
    });

    // The M5 is the default engine on the tailnet, and the page reads its stages in a separate callback.
    it('shows what an M5 recording says while it finishes and once it ends', async () => {
      const recorders = [], track = { stop: vi.fn(), addEventListener() {} };
      vi.stubGlobal('MediaRecorder', class {
        static isTypeSupported() { return true; }
        constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; recorders.push(this); }
        start() { this.state = 'recording'; }
        stop() { this.state = 'inactive'; } // held back, so the finishing line can be seen
        end() { this.ondataavailable?.({ data: new Blob(['synthetic slice']) }); this.onstop?.(); }
      });
      const base = fetch.getMockImplementation();
      fetch.mockImplementation(async (path, options) => !String(path).includes('.ts.net') ? base(path, options)
        : options?.method === 'POST' ? jsonResponse({ segments: [{ start: 0, end: 1, text: 'Synthetic words.', speaker: 'SPEAKER_00' }] }) : jsonResponse({ status: 'ok' }));
      navigator.mediaDevices.getUserMedia.mockResolvedValue({ getTracks: () => [track], getAudioTracks: () => [track] });
      const until = check => act(async () => { await vi.waitFor(check, { timeout: 4000 }); });
      fixture.restored = { id: 'synthetic-restored', version: 1, recording: { id: 'synthetic-restored', startedAt: 1, transcribe: true, retention: 'local' }, transcript, map: null, audio: null, stage: 'stopped', updatedAt: 1, segments: [] };
      window.history.replaceState(null, '', '/new?local=synthetic-restored');
      await act(async () => root.render(<BrowserRouter><SitesRuntimeContext.Provider value={sitesRuntime(['m5_tailnet'])}><SitesNewConversation /><LocationProbe /></SitesRuntimeContext.Provider></BrowserRouter>));
      expect(lines(false)).toContain(OPENED);
      await click('Start session'); await consent(); await click('Start transcription');
      await until(() => expect(recorders).toHaveLength(1));
      expect(lines(true)).toEqual([]);
      await act(async () => button('Stop recording').click());
      await until(() => expect(lines(true)).toContain('Finishing the last M5 Tailnet transcription…'));
      await act(async () => recorders[0].end());
      await until(() => expect(lines(true)).toContain('Recording finished (M5 Tailnet).'));
      expect(container.textContent).not.toContain(OPENED);
    });

    it('draws no recording status while a slow connection check runs', async () => {
      vi.useFakeTimers(); fetch.mockImplementation(() => new Promise(() => {}));
      await open(); await record();
      await act(async () => vi.advanceTimersByTimeAsync(3000));
      expect(lines(true)).toEqual([]); expect(lines(false)).toEqual(['Recording locally.']);
    });

    it('shows a private save that starts while the next recording is paused', async () => {
      privateUploads = true; await open(); await record(); await click('Pause recording');
      fetch.mockImplementationOnce(() => new Promise(() => {}));
      await click('Save audio privately');
      expect(lines(true)).toEqual(['Saving audio to your private files']);
    });

    it('stays off the screen through time, focus and panels', async () => {
      vi.useFakeTimers(); await open();
      const nothing = () => { expect(seen()).not.toContain('Opened from this device'); expect(lines(false)).toContain(OPENED); };
      await act(async () => vi.advanceTimersByTimeAsync(60_000)); nothing();
      await act(async () => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); }); nothing();
      await click('AI map'); nothing(); await click('AI map');
      await click('Collapse transcript'); nothing(); await click('Expand transcript'); nothing();
    });
  });

  it('still asks for consent first, and starts one session when the confirm is pressed twice', async () => {
    await mount();
    await click('Start session');
    expect(container.querySelector('dialog')).toBeTruthy();
    expect(fixture.sessions).toHaveLength(0);
    await consent();
    const confirm = button('Start recording');
    await act(async () => { confirm.click(); confirm.click(); });
    expect(fixture.sessions).toHaveLength(1);
    expect(fixture.sessions[0].cancelled).toBe(false);
  });

  it('allows leaving after stopping during microphone setup before any work exists', async () => {
    // There is no Cancel button (#267); Stop during microphone setup cancels without audio
    // (recordingSession.js stop(): microphone/authorizing/connecting -> cancel()).
    fixture.waitingForMic = true;
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await mount(true);
    await record();
    expect(button('Cancel session')).toBeUndefined();
    await click('Stop recording');
    expect(container.textContent).toContain('Recording canceled.');
    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);

    await act(async () => container.querySelector('[aria-label="Back to home"]').click());
    expect(confirm).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe('/');
  });

  it.each(['audio', 'transcript'])('still protects unsaved %s after capture has ended', async content => {
    localStorage.setItem('lct.conversation_retention.v1', 'ephemeral');
    transcribe = content === 'transcript';
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await mount(true);
    if (content === 'transcript') {
      await record('Record and transcribe');
      await deliverTranscript();
      await failWithoutAudio();
      expect(transcriptJSON().full_transcript).toBe('Hello there. Again.');
    } else {
      await record();
      await click('Stop recording');
      expect(container.querySelector('audio')).toBeTruthy();
    }

    const unload = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);
    await act(async () => container.querySelector('[aria-label="Back to home"]').click());
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Unsaved copies will be lost.'));
    expect(window.location.pathname).toBe('/new');
  });

  it('works with blocked browser storage and cancels a pending dialog on navigation', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage blocked'); });
    await mount(); await record(); expect(fixture.sessions).toHaveLength(1);
    // Nothing could be remembered, so the dialog is shown again.
    await failWithoutAudio(); await click('Start session'); await consent();
    await act(async () => root.unmount()); root = null;
    expect(fixture.sessions).toHaveLength(1); expect(container.querySelector('dialog')).toBeNull();
  });

  it('records locally after consent and exposes bounded audio with cloud save inactive', async () => {
    await mount(); await record();
    expect(fixture.sessions[0].options).toEqual({ transcribe: false, maxSessionSeconds: 300 });
    expect(container.textContent).toContain('Recording locally');
    await click('Stop recording');
    expect(container.querySelector('audio').getAttribute('src')).toBe('blob:synthetic-audio');
    expect(container.textContent).toContain('Browser saving status appears above');
    expect(button('Save audio privately').disabled).toBe(true);
    expect(fetch.mock.calls.map(call => call[0])).not.toContain('/api/cloud/soniox/session');
  });

  it('shows live/final transcript output without publishing it automatically', async () => {
    transcribe = true; await mount(); await record('Record and transcribe');
    expect(fixture.sessions[0].options.transcribe).toBe(true);
    await act(async () => fixture.sessions[0].callbacks.onTranscript({ finalText: 'Final words.', partialText: ' tentative', finalTokens: [{ text: 'Final words.', speaker: null, startMs: 0, endMs: 1000 }], partialTokens: [] }));
    expect(container.textContent).toContain('Final words. tentative');
    expect(container.querySelector('#final-transcript')).toBeNull();
    expect(container.querySelectorAll('[aria-label="Live transcript"]')).toHaveLength(1);
    expect(button('Copy transcript')).toBeTruthy();
    expect(fetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
  });

  it('saves audio through the existing authenticated private-file API only after a deliberate choice', async () => {
    privateUploads = true; await mount(); await record(); await click('Stop recording');
    const describedBy = button('Save audio privately').getAttribute('aria-describedby');
    expect(container.querySelector(`#${describedBy}`)?.textContent).toBe('Private cloud copies stay until you delete them. Saving privately does not publish them.');
    expect(fetch.mock.calls.map(call => call[1]?.method).filter(Boolean)).not.toContain('POST');
    fetch.mockImplementationOnce(async () => new Response(JSON.stringify({ file: { id: 'synthetic-private' } }), { status: 201 }));
    await click('Save audio privately');
    const [path, options] = fetch.mock.lastCall;
    expect(path).toBe('/api/cloud/files'); expect(options.method).toBe('POST');
    expect(options.credentials).toBe('same-origin'); expect(options.headers['X-LCT-Storage-Write']).toBe('1');
    expect(options.body).toBeInstanceOf(File); expect(options.body.size).toBe(new Blob(['synthetic audio']).size);
    expect(options.body.type).toBe('audio/webm');
    expect(container.textContent).toContain('Audio saved to your private cloud files');
  });

  it('keeps live transcription available when private storage setup fails', async () => {
    transcribe = true;
    fetch.mockImplementation(async path => path === '/api/cloud/files/status'
      ? jsonResponse({ error: 'Storage unavailable' }, 503)
      : jsonResponse({ enabled: true, configured: true, max_session_seconds: 300 }));
    await mount();
    expect(transcriptionSwitch().checked).toBe(true);
    expect(button('Start session').disabled).toBe(false);
    await record('Record and transcribe');
    expect(fixture.sessions[0].options.transcribe).toBe(true);
  });

  it('keeps private saving available when the transcription check times out', async () => {
    vi.useFakeTimers();
    privateUploads = true;
    const normal = fetch.getMockImplementation();
    fetch.mockImplementation((path, options) => path === '/api/cloud/soniox/status'
      ? new Promise(() => {}) : normal(path, options));
    await mount();
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    await record();
    await click('Stop recording');
    expect(button('Save audio privately').disabled).toBe(false);
  });

  it('makes stalled setup elapsed/cancellable and allows a successful explicit retry', async () => {
    vi.useFakeTimers(); fetch.mockImplementation(() => new Promise(() => {}));
    await mount();
    // A check that may still be fast says nothing yet, and makes no claim about transcription.
    expect(container.textContent).not.toContain('Checking connections');
    expect(container.textContent).not.toContain('Live transcription is not available yet');
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(container.textContent).toContain('Checking connections');
    expect(container.textContent).toContain('2 s elapsed');
    await click('Cancel connection check');
    expect(container.textContent).toContain('Setup stopped or timed out');
    fetch.mockImplementation(async () => new Response(JSON.stringify({ enabled: false, synthetic_only: true })));
    await click('Check connections');
    expect(button('Check connections')).toBeTruthy(); expect(button('Cancel connection check')).toBeUndefined();
  });

  it('bounds setup without relying on fetch honoring the abort signal', async () => {
    vi.useFakeTimers(); fetch.mockImplementation(() => new Promise(() => {})); await mount();
    await act(async () => vi.advanceTimersByTimeAsync(15_000));
    expect(container.textContent).toContain('Setup stopped or timed out');
    expect(button('Cancel connection check')).toBeUndefined();
    expect(button('Check connections')).toBeTruthy();
  });

  it('keeps local audio and warns about uncertain private-save outcome after cancellation', async () => {
    transcribe = true; privateUploads = true; await mount(); await record(); await click('Stop recording');
    fetch.mockImplementationOnce(() => new Promise(() => {}));
    await click('Save audio privately'); expect(container.textContent).toContain('Saving audio to your private files');
    await click('Cancel private save');
    expect(container.textContent).toContain('check your private files before retrying');
    expect(container.querySelector('audio')).toBeTruthy(); expect(button('Save audio privately').disabled).toBe(false);
    expect(button('Check connections').closest('details')).toBeNull();
    expect(button('Save audio privately').textContent).toBe('Save audio privately');
  });

  it('releases local playback URLs on navigation, without late callback leakage', async () => {
    await mount(); await record(); await click('Stop recording');
    const active = fixture.sessions[0];
    await act(async () => root.unmount()); root = null;
    expect(active.stops).toBe(1); expect(revokeURL).toHaveBeenCalledWith('blob:synthetic-audio');
    await act(async () => active.callbacks.onAudio({ blob: new Blob(['late']), mimeType: 'audio/webm', complete: false }));
    expect(createURL).toHaveBeenCalledTimes(1);
    const receipts = JSON.parse(localStorage.getItem('lct.recording_timing.v1'));
    expect(receipts.length).toBeLessThanOrEqual(12);
    expect(Object.keys(receipts[0]).sort()).toEqual(['durationMs', 'mode', 'outcome', 'retryCount', 'stage']);
  });

  it('offers a live transcript snapshot, then matching audio and completed transcript after stopping, without publishing', async () => {
    transcribe = true; await mount(); await record('Record and transcribe');
    await deliverTranscript();
    expect(container.querySelector('[aria-label="Transcript file"]')).toBeTruthy();
    expect(transcriptJSON().transcription_complete).toBe(false);
    expect(button('Save transcript privately').disabled).toBe(true);
    expect(createURL).toHaveBeenCalledWith(expect.any(File));
    expect(fetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
    await click('Stop recording');
    const audioName = container.querySelector('a[download$=".webm"]').getAttribute('download');
    const transcriptName = container.querySelector('a[download$=".transcript.json"]').getAttribute('download');
    const recordingId = audioName.match(/^recording-(.+)\.webm$/)?.[1];
    expect(recordingId).toBeTruthy();
    expect(transcriptName).toBe(`recording-${recordingId}.transcript.json`);
    expect(transcriptJSON()).toMatchObject({
      recording_id: recordingId, transcription_complete: true, full_transcript: 'Hello there. Again.',
      utterances: [
        { speaker_id: 'S1', text: 'Hello there.', timestamp_start: 1.25, timestamp_end: 2.25, duration_seconds: 1 },
        { speaker_id: 'S2', text: ' Again.', timestamp_start: 2.5, timestamp_end: 3, duration_seconds: 0.5 },
      ],
    });
    expect(transcriptJSON().source_tokens.map(token => token.text)).toEqual(['Hello there.', ' Again.']);
    const audioDescription = button('Save audio privately').getAttribute('aria-describedby');
    const transcriptDescription = button('Save transcript privately').getAttribute('aria-describedby');
    expect(audioDescription).not.toBe(transcriptDescription);
    expect(container.querySelector(`#${audioDescription}`)?.textContent).toContain('stay until you delete them');
    expect(container.querySelector(`#${transcriptDescription}`)?.textContent).toContain('Saving privately does not publish them');
    expect(fetch.mock.calls.map(call => call[1]?.method).filter(Boolean)).not.toContain('POST');
  });

  it('sends the actual JSON File through the same-origin private API only on explicit save', async () => {
    transcribe = true; privateUploads = true; await mount(); await record('Record and transcribe');
    await deliverTranscript(); await click('Stop recording');
    const expected = transcriptJSON();
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['/api/cloud/soniox/status', '/api/cloud/files/status', '/api/cloud/openrouter/status']);
    const describedBy = button('Save transcript privately').getAttribute('aria-describedby');
    expect(container.querySelector(`#${describedBy}`)?.textContent).toBe('Private cloud copies stay until you delete them. Saving privately does not publish them.');
    fetch.mockImplementationOnce(async () => new Response(JSON.stringify({ file: { id: 'synthetic-transcript' } }), { status: 201 }));
    await click('Save transcript privately');
    const [path, options] = fetch.mock.lastCall;
    expect(path).toBe('/api/cloud/files');
    expect(options).toMatchObject({ method: 'POST', credentials: 'same-origin' });
    expect(options.headers).toMatchObject({ 'Content-Type': 'application/json', 'X-LCT-Storage-Write': '1' });
    expect(options.body).toBeInstanceOf(File);
    expect(options.body.name).toBe(`recording-${expected.recording_id}.transcript.json`);
    expect(options.body.type).toBe('application/json');
    expect(JSON.parse(await readFile(options.body))).toEqual(expected);
    expect(container.textContent).toContain('Transcript saved to your private cloud files');
  });

  it('keeps transcript download available while synthetic storage disables private save', async () => {
    transcribe = true; await mount(); await record('Record and transcribe');
    await deliverTranscript(); await click('Stop recording');
    expect(container.querySelector('a[download$=".transcript.json"]')).toBeTruthy();
    expect(button('Save transcript privately').disabled).toBe(true);
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['/api/cloud/soniox/status', '/api/cloud/files/status', '/api/cloud/openrouter/status']);
  });

  it('retains partial transcript JSON without audio after cancelling a private save', async () => {
    transcribe = true; privateUploads = true; await mount(); await record('Record and transcribe');
    await deliverTranscript(); await failWithoutAudio();
    expect(container.querySelector('audio')).toBeNull();
    expect(transcriptJSON().transcription_complete).toBe(false);
    fetch.mockImplementationOnce(() => new Promise(() => {}));
    await click('Save transcript privately');
    expect(container.textContent).toContain('Saving transcript to your private files');
    await click('Cancel private save');
    expect(container.textContent).toContain('check your private files before retrying');
    expect(transcriptJSON().full_transcript).toBe('Hello there. Again.');
    expect(container.querySelector('a[download$=".transcript.json"]')).toBeTruthy();
    expect(button('Save transcript privately').disabled).toBe(false);
  });

  it('bounds a transcript-only private save and preserves its local download', async () => {
    transcribe = true; privateUploads = true; await mount(); await record('Record and transcribe');
    await deliverTranscript(); await failWithoutAudio();
    vi.useFakeTimers(); fetch.mockImplementationOnce(() => new Promise(() => {}));
    await click('Save transcript privately');
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(container.textContent).toContain('check your private files before retrying');
    expect(container.querySelector('a[download$=".transcript.json"]')).toBeTruthy();
    expect(button('Save transcript privately').disabled).toBe(false);
  });

  it('confirms replacement after transcript-only failure and releases both artifact URLs on navigation', async () => {
    transcribe = true; privateUploads = true;
    createURL.mockImplementationOnce(() => 'blob:transcript-old').mockImplementationOnce(() => 'blob:transcript-new');
    await mount(); await record('Record and transcribe'); await deliverTranscript(); await failWithoutAudio();
    const oldName = container.querySelector('a[download$=".transcript.json"]').getAttribute('download');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await click('Start session');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(container.querySelector('a[download$=".transcript.json"]').getAttribute('download')).toBe(oldName);
    expect(fixture.sessions).toHaveLength(1);
    await record('Record and transcribe', { agreed: true });
    expect(fixture.sessions).toHaveLength(2);
    expect(container.querySelector('[aria-label="Transcript file"]')).toBeNull();
    expect(revokeURL).toHaveBeenCalledWith('blob:transcript-old');
    await deliverTranscript(); await failWithoutAudio();
    expect(container.querySelector('a[download$=".transcript.json"]').getAttribute('download')).not.toBe(oldName);
    fetch.mockImplementationOnce(() => new Promise(() => {}));
    await click('Save transcript privately');
    const uploadSignal = fetch.mock.lastCall[1].signal;
    await act(async () => root.unmount()); root = null;
    expect(uploadSignal.aborted).toBe(true);
    expect(revokeURL).toHaveBeenCalledWith('blob:transcript-new');
  });

  async function readyMap(partial = false, browser = false) {
    transcribe = true; generation = true;
    await mount(browser); await record('Record and transcribe'); await deliverTranscript();
    expect(container.querySelector('[aria-label="Conversation map"]')).toBeTruthy();
    expect(generationCalls()).toHaveLength(0);
    if (partial) await failWithoutAudio(); else await click('Stop recording');
  }
  async function permitMap() { await act(async () => container.querySelector('[aria-label="Conversation map"] input').click()); }
  const generationCalls = () => fetch.mock.calls.filter(call => call[0] === '/api/cloud/openrouter/generate');

  it.each([['gemini', 'Gemini', 'Google Gemini through Google AI Studio'],
    ['anthropic', 'Anthropic', 'Anthropic (Claude)']])('requires new consent after choosing %s and sends only to that backend', async (backend, header, recipient) => {
    await readyMap(); await permitMap();
    const selector = container.querySelector('#map-inference-backend');
    expect(selector.value).toBe('openrouter');
    await act(async () => { selector.value = backend; selector.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(container.querySelector('[aria-label="Conversation map"] input').checked).toBe(false);
    expect(button('Generate conversation map').disabled).toBe(true);
    expect(container.textContent).toContain(recipient);
    expect(fetch.mock.calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(0);
    await permitMap(); await click('Generate conversation map');
    const posts = fetch.mock.calls.filter(([, options]) => options?.method === 'POST');
    expect(posts).toHaveLength(1); expect(posts[0][0]).toBe(`/api/cloud/${backend}/generate`);
    expect(posts[0][1].headers).toEqual({ 'Content-Type': 'application/json', [`X-LCT-${header}-Consent`]: 'generate-v1' });
    expect(container.querySelector('#recording-map-json')).toBeTruthy();
  });

  it('requires separate map processing consent and verifies exact finalized source before offering an unsaved result', async () => {
    await readyMap(false, true);
    expect(button('Generate conversation map').disabled).toBe(true);
    await click('Generate conversation map'); expect(generationCalls()).toHaveLength(0);
    await permitMap(); await click('Generate conversation map');
    const [path, options] = generationCalls()[0];
    expect(path).toBe('/api/cloud/openrouter/generate');
    expect(options).toMatchObject({ method: 'POST', credentials: 'same-origin', redirect: 'error',
      headers: { 'Content-Type': 'application/json', 'X-LCT-OpenRouter-Consent': 'generate-v1' } });
    const source = JSON.parse(options.body).source;
    expect(source.complete).toBe(true); expect(source.finalTokens).toEqual(transcript.finalTokens);
    expect(JSON.parse(container.querySelector('#recording-map-json').value)).toEqual(generated(source).bundle);
    expect(container.textContent).toContain('Your map is ready. Browser saving status appears above');
    expect(container.querySelector('a[download$=".threads"]').getAttribute('download')).toBe(`recording-${source.recordingId}.threads`);
    expect(button('Save map privately').disabled).toBe(true);
    expect(fetch.mock.calls.filter(call => call[1]?.method === 'POST')).toHaveLength(1);
    // This recording saves in the browser, and whether that save has finished by now is a matter of timing:
    // if it has not, leaving asks first. Either way the answer here is yes. The warning itself is tested
    // below, on a recording that is never saved.
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await click('Explore map');
    const handoff = JSON.parse(container.querySelector('[data-testid="location"]').textContent);
    expect(handoff).toEqual({ remember: false, generatedMapId: expect.any(String) });
    expect(readGeneratedMap(handoff.generatedMapId)).toEqual(generated(source).bundle);
    expect(generatedMapHasAudio(handoff.generatedMapId)).toBe(true);
    expect(window.history.state.usr).toEqual(handoff);
    expect(JSON.stringify(window.history.state)).not.toContain('Hello there.');
  });

  it('keeps partial source explicit and saves only the actual generated map file on deliberate private save', async () => {
    privateUploads = true; await readyMap(true);
    expect(container.textContent).toContain('partial transcript; unfinished words are excluded');
    await permitMap(); await click('Generate conversation map');
    const expected = JSON.parse(container.querySelector('#recording-map-json').value);
    expect(expected.transcription_complete).toBe(false);
    expect(fetch.mock.calls.filter(call => call[0] === '/api/cloud/files' && call[1]?.method === 'POST')).toHaveLength(0);
    fetch.mockImplementationOnce(async () => jsonResponse({ file: { id: 'synthetic-map' } }, 201));
    await click('Save map privately');
    const [path, options] = fetch.mock.lastCall;
    expect(path).toBe('/api/cloud/files'); expect(options.body).toBeInstanceOf(File);
    expect(options.body.name).toBe(`recording-${expected.conversation_id}.threads`);
    expect(JSON.parse(await readFile(options.body))).toEqual(expected);
    expect(container.textContent).toContain('Map saved to your private cloud files');
  });

  it.each([401, 429, 503])('keeps recording downloads and makes no automatic retry after generation HTTP %s', async status => {
    await readyMap(); await permitMap();
    fetch.mockImplementationOnce(async () => jsonResponse({ error: 'fixture upstream detail' }, status));
    await click('Generate conversation map');
    expect(generationCalls()).toHaveLength(1);
    expect(container.querySelector('#recording-map-json')).toBeNull();
    expect(container.querySelector('a[download$=".transcript.json"]')).toBeTruthy();
    expect(container.textContent).not.toContain('fixture upstream detail');
    // The failure must stay visible once the map panel is closed: the map button carries it.
    await click('Close tools');
    expect(container.querySelector('[aria-label="Conversation tools"]').hidden).toBe(true);
    expect(container.querySelector('[aria-label="AI map · Needs attention"]')).toBeTruthy();
    expect(container.textContent).toContain('The AI map needs attention.');
    await click('AI map · Needs attention');
    await click('Generate conversation map');
    expect(generationCalls()).toHaveLength(2); expect(container.querySelector('#recording-map-json')).toBeTruthy();
    expect(container.querySelector('[aria-label="AI map"]')).toBeTruthy();
    expect(container.textContent).not.toContain('The AI map needs attention.');
    expect(JSON.parse(localStorage.getItem('lct.recording_map_timing.v1')).at(-1)).toMatchObject({ stage: 'generate', outcome: 'success', retryCount: 1 });
  });

  it('keeps audio/transcript usable when map status fails and refuses an inactive map without a POST', async () => {
    transcribe = true; await mount(); await record('Record and transcribe'); await deliverTranscript();
    fetch.mockImplementationOnce(async () => jsonResponse({ error: 'fixture unavailable' }, 503)); await click('Retry generation setup'); await click('Stop recording');
    expect(container.textContent).toContain('Generation setup is unavailable');
    expect(container.querySelector('a[download$=".transcript.json"]')).toBeTruthy();
    expect(button('Start session').disabled).toBe(false);
    await click('Retry generation setup');
    expect(button('Generate conversation map').disabled).toBe(true);
    await click('Generate conversation map'); expect(generationCalls()).toHaveLength(0);
  });

  it.each(['cancel', 'timeout', 'navigation'])('settles stalled generation on %s without accepting a late result or automatic retry', async mode => {
    privateUploads = true; await readyMap(); await permitMap(); vi.useFakeTimers();
    let finish; fetch.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await click('Generate conversation map');
    const source = JSON.parse(generationCalls()[0][1].body).source;
    const signal = generationCalls()[0][1].signal;
    await act(async () => vi.advanceTimersByTimeAsync(31_000));
    expect(container.textContent).toContain('Generating conversation map · 31s elapsed · Time remaining unknown');
    expect(button('Start session').disabled).toBe(true);
    expect(transcriptionSwitch().disabled).toBe(true);
    expect(button('Save audio privately').disabled).toBe(true);
    expect(button('Save transcript privately').disabled).toBe(true);
    if (mode === 'navigation') { await act(async () => root.unmount()); root = null; }
    else if (mode === 'timeout') await act(async () => vi.advanceTimersByTimeAsync(MAP_CLIENT_DEADLINE_MS - 31_000));
    else await click('Cancel');
    expect(signal.aborted).toBe(true);
    await act(async () => finish(jsonResponse({ request_id: '00000000-0000-4000-8000-000000000001', artifact: generated(source).bundle })));
    expect(generationCalls()).toHaveLength(1); expect(container.querySelector('#recording-map-json')).toBeNull();
    const timings = JSON.parse(localStorage.getItem('lct.recording_map_timing.v1'));
    expect(timings.at(-1)).toMatchObject({ stage: 'generate', outcome: mode === 'timeout' ? 'timeout' : 'cancelled' });
    expect(Object.keys(timings.at(-1)).sort()).toEqual(['durationMs', 'outcome', 'retryCount', 'stage']);
    expect(timings.length).toBeLessThanOrEqual(12);
    if (mode !== 'navigation') {
      expect(container.textContent).toContain('does not confirm billing stopped');
      expect(container.querySelector('a[download$=".transcript.json"]')).toBeTruthy();
    }
    // Drain immediate tasks (nested zero-delay timers fire at least1ms later in the fake clock).
    // App elapsed intervals/deadlines are >=1000ms and would still count as leaks.
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('retains a prior valid map after a deliberately requested replacement fails', async () => {
    await readyMap(); await permitMap(); await click('Generate conversation map');
    const original = container.querySelector('#recording-map-json').value;
    fetch.mockImplementationOnce(async () => jsonResponse({ error: 'fixture failure' }, 502));
    await click('Generate another map');
    expect(container.querySelector('#recording-map-json').value).toBe(original);
    expect(generationCalls()).toHaveLength(2); expect(button('Explore map')).toBeTruthy();
  });
  // tests/intent/note-to-audio.md
  it('a note names its speakers as the transcript does, and the mark goes with the recording it was made on', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permitMap();
    await click('Generate conversation map');
    const history = () => container.querySelector('[aria-label="Transcript history"]');
    await act(async () => [...history().querySelectorAll('button')].find(b => b.textContent === 'Speaker S1').click());
    const field = history().querySelector('input');
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, 'Mirela'); field.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await click('Synthetic recorded moment');
    const row = container.querySelector('[aria-label="Selected idea"] li');
    expect(row.textContent).toContain('Mirela');
    await act(async () => row.querySelector('button').click());
    expect(history().querySelector('[aria-current="true"]')).not.toBeNull();
    await click('Stop recording'); vi.spyOn(window, 'confirm').mockReturnValue(true);
    await record('Record and transcribe', { agreed: true }); await deliverTranscript();
    expect(history().textContent).toContain('Hello there.');
    expect(history().querySelector('[aria-current="true"]')).toBeNull();
  });
  it('saves with each part where it starts in the transcript', async () => {
    transcribe = true; let stored; fixture.write = snapshot => { stored = snapshot; return 'r'; };
    await mount(); await record('Record and transcribe'); await deliverTranscript();
    await click('Stop recording'); for (let i = 0; i < 100 && !stored?.segments?.length; i++) await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
    expect(stored?.segments).toEqual([{ number: 1, mimeType: 'audio/webm', complete: true, bytes: 15, offsetMs: 0 }]);
  });
  it('a note leads to its line in the transcript at any time, and to its audio only while the microphone is off', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permitMap();
    await click('Generate conversation map');
    const idea = () => container.querySelector('[aria-label="Selected idea"]');
    const marked = () => [...container.querySelectorAll('[aria-label="Transcript history"] [aria-current="true"]')].map(line => line.textContent);
    const plays = () => idea().querySelectorAll('[aria-label^="Play from"]').length;
    await click('Synthetic recorded moment');
    expect(idea().textContent).toContain('Hello there.');
    expect(idea().textContent).toContain('Pause or stop to listen: playing now would be recorded.');
    expect(plays()).toBe(0);
    expect(marked()).toEqual([]);
    await click('Collapse transcript');
    await act(async () => idea().querySelector('li button').click());
    expect(marked()).toEqual([expect.stringContaining('Hello there.')]);
    await act(async () => fixture.sessions.at(-1).callbacks.onAudio({ blob: new Blob(['synthetic audio'], { type: 'audio/webm' }), mimeType: 'audio/webm', complete: true }));
    await click('Pause recording');
    expect(idea().textContent).not.toContain('Pause or stop to listen');
    expect(plays()).toBe(1);
    await click('Resume recording');
    expect(plays()).toBe(0);
  });
  it('maps finalized words while recording, retains consent on new words, and keeps Pause/Stop available during generation', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permitMap();
    let respond; fetch.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
    await click('Generate conversation map');
    const source = JSON.parse(generationCalls()[0][1].body).source;
    expect(source.complete).toBe(false);
    expect(button('Pause recording').disabled).toBe(false); expect(button('Stop recording').disabled).toBe(false);
    const updated = { ...transcript, finalTokens: [...transcript.finalTokens, { text: ' Another point.', speaker: 'S2', startMs: 4000, endMs: 5000 }] };
    await deliverTranscript(updated);
    expect(container.querySelector('[aria-label="Conversation map"] input').checked).toBe(true);
    await act(async () => respond(jsonResponse({ request_id: '00000000-0000-4000-8000-000000000001', artifact: generated(source).bundle })));
    expect(container.querySelector('[aria-label="Rendered graph"]').textContent).toContain('Synthetic recorded moment');
    expect(container.textContent).toContain('New words are waiting');
    await click('Pause recording'); expect(button('Resume recording')).toBeTruthy(); expect(transcriptionSwitch().disabled).toBe(true);
    expect(document.activeElement).toBe(button('Resume recording'));
    transcribe = false; await click('Check connections');
    expect(transcriptionSwitch().disabled).toBe(true);
    expect(container.textContent).not.toContain('Turn it off in Settings to record audio only.');
    transcribe = true; await click('Check connections');
    const id = transcriptJSON().recording_id;
    await click('Resume recording'); await deliverTranscript({ ...transcript, finalTokens: [{ text: 'Resumed words.', speaker: 'S1', startMs: 10, endMs: 1000 }], partialText: '' });
    expect(transcriptJSON().recording_id).toBe(id);
    expect(transcriptJSON().full_transcript).toBe('Hello there. Again. Another point.\nResumed words.');
    expect(container.querySelector('[aria-label="Rendered graph"]')).toBeTruthy();
    await click('Stop recording');
    // Two parts, one per stretch between pauses: one download, and the parts themselves when asked for.
    expect(button('Download audio')).toBeTruthy(); expect(container.querySelectorAll('audio')).toHaveLength(0);
    await act(async () => { const parts = [...container.querySelectorAll('details')].find(item => item.textContent.startsWith('Separate parts (2)')); parts.open = true; parts.dispatchEvent(new Event('toggle')); });
    expect(container.querySelectorAll('audio')).toHaveLength(2);
    expect(transcriptJSON().transcription_complete).toBe(true);
    await click('Generate another map');
    expect(JSON.parse(container.querySelector('#recording-map-json').value).utterances.at(-1).speaker_id).toBe('segment-2:S1');
  });

  it('uses one expandable transcript panel and copies only confirmed words', async () => {
    transcribe = true; const writeText = vi.fn(async () => {}); navigator.clipboard = { writeText };
    await mount(); await record('Record and transcribe'); await deliverTranscript();
    await click('Copy transcript'); expect(writeText).toHaveBeenCalledWith('Hello there. Again.');
    expect(container.querySelector('#final-transcript')).toBeNull();
    await click('Collapse transcript'); expect(button('Expand transcript')).toBeTruthy();
    await click('Expand transcript'); await click('Full screen transcript'); expect(button('Exit full screen transcript')).toBeTruthy();
    await click('Exit full screen transcript'); expect(button('Pause recording')).toBeTruthy();
  });

  it('schedules bounded live updates despite frequent transcript events, serializes them, and disables automatic retry after failure', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permitMap(); vi.useFakeTimers();
    await act(async () => container.querySelector('[aria-label="Update map while I speak"]').click());
    const longer = { ...transcript, finalTokens: [...transcript.finalTokens, { text: ' We discuss a synthetic community garden, then a reading group, then the decisions needed to make both work. More source words accumulate while recording continues.', speaker: 'S2', startMs: 4000, endMs: 6000 }] };
    let respond; fetch.mockImplementationOnce(() => new Promise(resolve => { respond = resolve; }));
    for (let i = 0; i < 4; i++) { await deliverTranscript(longer); await act(async () => vi.advanceTimersByTimeAsync(500)); }
    expect(generationCalls()).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(50000)); expect(generationCalls()).toHaveLength(1);
    await act(async () => respond(jsonResponse({ error: 'synthetic refusal' }, 429)));
    expect(container.querySelector('[aria-label="Update map while I speak"]').checked).toBe(false);
    await deliverTranscript({ ...longer, finalTokens: [...longer.finalTokens, { text: ' More words.', speaker: 'S2', startMs: 7000, endMs: 8000 }] });
    await act(async () => vi.advanceTimersByTimeAsync(90000)); expect(generationCalls()).toHaveLength(1);
    expect(container.querySelector('[aria-label="Live transcript"]').textContent).toContain('More words.');
  });

  it('caps automatic attempts at six even with an ongoing transcript and preserves explicit manual control', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permitMap(); vi.useFakeTimers();
    await act(async () => container.querySelector('[aria-label="Update map while I speak"]').click());
    let tokens = [...transcript.finalTokens];
    for (let i = 0; i < 8; i++) {
      tokens = [...tokens, { text: ' Synthetic additional words about a community garden, reading together, and neighborhood projects. We follow one more thread as the conversation develops.', speaker: 'S2', startMs: 4000 + i * 1000, endMs: 5000 + i * 1000 }];
      await deliverTranscript({ ...transcript, finalTokens: tokens });
      await act(async () => vi.advanceTimersByTimeAsync(46000));
    }
    expect(generationCalls()).toHaveLength(6);
    expect(container.querySelector('[aria-label="Update map while I speak"]').disabled).toBe(true);
    expect(button('Pause recording')).toBeTruthy();
    await click('Generate another map'); expect(generationCalls()).toHaveLength(7);
  });

  it('marks an unchanged live snapshot complete on Stop without another provider request', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permitMap();
    await click('Generate conversation map');
    expect(JSON.parse(container.querySelector('#recording-map-json').value).transcription_complete).toBe(false);
    await click('Stop recording');
    expect(JSON.parse(container.querySelector('#recording-map-json').value).transcription_complete).toBe(true);
    expect(generationCalls()).toHaveLength(1);
  });

  // Owner, 2026-11-30: a live map arrives every minute or so, and the line announcing it stayed for the whole recording.
  it('adds no line above the canvas when a live map arrives', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permitMap();
    // Outside the tools panel: the map's own panel says what it needs to, and is closed unless asked for.
    const lines = () => [...container.querySelectorAll('p[role="status"]')].filter(line => !line.closest('[aria-label="Conversation tools"]')).map(line => line.textContent);
    const before = lines();
    await click('Generate conversation map');
    expect(JSON.parse(container.querySelector('#recording-map-json').value).conversation_title).toBe('Synthetic generated recording');
    expect(lines()).toEqual(before);
    expect(container.textContent).not.toMatch(/map updated/i);
  });

  it('drops the notice about an unreadable saved map once a new map arrives', async () => {
    const id = 'synthetic-restored';
    fixture.restored = { id, version: 1, recording: { id, startedAt: 1, transcribe: true, retention: 'local' }, transcript, map: null, mapUnreadable: true, audio: null, stage: 'stopped', updatedAt: 1, segments: [] };
    generation = true; window.history.replaceState(null, '', `/new?local=${id}`); await mount(true);
    expect(container.textContent).toContain('This saved map could not be read');
    await permitMap(); await click('Generate conversation map');
    expect(container.querySelector('#recording-map-json')).toBeTruthy();
    expect(container.textContent).not.toContain('This saved map could not be read');
  });

});

it('starts a fresh ephemeral conversation after opening a saved one without restoring over the new session', async () => {
  const id = 'synthetic-restored'; fixture.restored = { id, version: 1, recording: { id, startedAt: 1, transcribe: true, retention: 'local' }, transcript, map: null, audio: null, stage: 'stopped', updatedAt: 1, segments: [] };
  window.history.replaceState(null, '', `/new?local=${id}`); await mount(true);
  expect(container.textContent).toContain('Opened from this device');
  await click('More options'); await click('Settings');
  await act(async () => [...container.querySelectorAll('input[type=radio]')].find(input => input.parentElement.textContent === 'Ephemeral').click());
  await click('Close tools'); await act(async () => new Promise(resolve => setTimeout(resolve, 250)));
  await record(); await click('Stop recording');
  expect(window.location.search).toBe(''); expect(container.textContent).toContain('Ephemeral · download');
  expect(container.textContent).not.toContain('Opening saved conversation'); expect(button('Start session').disabled).toBe(false);
});

// Critique 2026-11-25 issue 3, owner ruling 2026-11-26: at the shared limit, /new stops promising a transcript.
for (const voiceState of ['limited', 'idle']) it(`says transcription is closed for now only at its shared limit (indicator=${voiceState})`, async () => {
  transcribe = true; fixture.voiceState = voiceState;
  await mount();
  await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
  const limited = voiceState === 'limited';
  expect(container.textContent.includes('Live transcription is closed for now')).toBe(limited);
  expect(transcriptionSwitch().checked).toBe(!limited);
  if (limited) {
    // Audio-only still starts, and the consent dialog promises no transcript.
    await click('Start session');
    expect(container.querySelector('dialog').textContent).toContain('Record audio locally');
    await consent(); await click('Start recording');
    expect(fixture.sessions.at(-1).options.transcribe).toBe(false);
  }
});

it('records audio only at the shared limit even after the visitor chose transcription', async () => {
  transcribe = true;
  await mount();
  // Off then on, so the choice is the visitor's own rather than the default.
  await chooseTranscription(false); await chooseTranscription(true);
  await act(async () => fixture.report('limited'));
  expect(container.textContent).toContain('You can still record audio.');
  await click('Start session');
  expect(container.querySelector('dialog').textContent).toContain('Record audio locally');
  await consent(); await click('Start recording');
  expect(fixture.sessions.at(-1).options.transcribe).toBe(false);
});

it('closes a transcription consent dialog when the shared limit arrives while it is open', async () => {
  transcribe = true;
  await mount();
  await chooseTranscription(true); await click('Start session');
  expect(container.querySelector('dialog')).toBeTruthy();
  await act(async () => fixture.report('limited'));
  expect(container.querySelector('dialog')).toBeNull();
  expect(container.textContent).toContain('Live transcription is closed for now');
  expect(fixture.sessions).toHaveLength(0);
});

// Test intent (review round 8, PAUSED-SHAPE): while shared calls are paused (the shared budget cannot be read)
// the page offers audio only, as at the shared limit, but must not say a limit was reached: none was.
it('records audio only while shared transcription is paused, and says paused rather than a limit reached', async () => {
  transcribe = true;
  await mount();
  await chooseTranscription(false); await chooseTranscription(true);
  await act(async () => fixture.report('paused'));
  expect(container.textContent).toContain('Live transcription is closed for now. Shared transcription is paused on this Site. You can still record audio.');
  expect(container.textContent).not.toContain('shared limit');
  await click('Start session');
  expect(container.querySelector('dialog').textContent).toContain('Record audio locally');
  await consent(); await click('Start recording');
  expect(fixture.sessions.at(-1).options.transcribe).toBe(false);
});
it('keeps the shared-limit sentence for the shared limit', async () => {
  transcribe = true; fixture.voiceState = 'limited';
  await mount();
  await act(async () => new Promise(resolve => setTimeout(resolve, 0)));
  expect(container.textContent).toContain('Live transcription is closed for now. It has reached its shared limit. You can still record audio.');
  expect(container.textContent).not.toContain('paused on this Site');
});

describe('Sites recording page: canvas map status, speaker names and Explore', () => {
  const permit = () => act(async () => container.querySelector('[aria-label="Conversation map"] input').click());
  const calls = () => fetch.mock.calls.filter(call => call[0] === '/api/cloud/openrouter/generate');
  const beat = () => container.querySelector('[aria-label="Live map"]');
  const beatButton = name => [...beat().querySelectorAll('button')].find(element => element.textContent === name);
  const tools = () => container.querySelector('aside[aria-label="Conversation tools"]');
  const mapJSON = () => JSON.parse(container.querySelector('#recording-map-json').value);
  const explore = () => container.querySelector('footer button[aria-label="Explore map"]');
  async function rename(label, name) {
    await click(`Rename ${label}`);
    const input = container.querySelector(`input[aria-label="Name for ${label}"]`);
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })));
  }

  it('runs a deliberate map from the canvas while the map panel stays closed', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe');
    expect(beat()).toBeNull();
    await deliverTranscript();
    expect(beat().textContent).toContain('Live map is off');
    // One pill, in the top bar and never over the canvas (tests/intent/live-map-availability.md).
    expect(container.querySelectorAll('[aria-label="Live map"]')).toHaveLength(1);
    expect(container.querySelector('[aria-label="Conversation canvas"]').contains(beat())).toBe(false);
    await permit();
    expect(beat().textContent).toContain('3 new words');
    await act(async () => beatButton('Map now').click());
    expect(calls()).toHaveLength(1);
    expect(container.querySelector('[aria-label="Rendered graph"]').textContent).toContain('Synthetic recorded moment');
    expect(beat().textContent).toContain('Map is up to date');
    expect(beat().querySelector('button')).toBeNull();
    expect(tools().hidden).toBe(true);
    await deliverTranscript({ ...transcript, finalTokens: [...transcript.finalTokens, { text: ' One more point.', speaker: 'S2', startMs: 4000, endMs: 5000 }] });
    expect(beat().textContent).toContain('3 new words');
    expect(beatButton('Map now')).toBeTruthy();
  });

  it('opens the map panel from the canvas when the map still needs permission, and yields to it', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript();
    await act(async () => beatButton('Set up').click());
    expect(tools().hidden).toBe(false);
    expect(container.querySelector('[aria-label="Conversation map"]').closest('[hidden]')).toBeNull();
    expect(beat()).toBeNull();
    expect(calls()).toHaveLength(0);
  });

  it('counts down to the next automatic update on the canvas', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permit(); vi.useFakeTimers();
    await act(async () => container.querySelector('[aria-label="Update map while I speak"]').click());
    expect(beat().textContent).toContain('Listening · 3 new words');
    const longer = { ...transcript, finalTokens: [...transcript.finalTokens, { text: ' We discuss a synthetic community garden, then a reading group, then the decisions needed to make both work. More source words accumulate while recording continues.', speaker: 'S2', startMs: 4000, endMs: 6000 }] };
    await deliverTranscript(longer); await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(calls()).toHaveLength(1);
    const more = { ...longer, finalTokens: [...longer.finalTokens, { text: ' A second stretch of synthetic words follows about the garden rota, the reading list and who brings the tea each week, long enough to count.', speaker: 'S1', startMs: 7000, endMs: 9000 }] };
    await deliverTranscript(more); await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(beat().textContent).toMatch(/Next map in 4\d s · 25 new words/);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(beat().textContent).toMatch(/Next map in 3\d s · 25 new words/);
    await act(async () => vi.advanceTimersByTimeAsync(40_000));
    expect(calls()).toHaveLength(2);
  });

  it('labels the map with names typed in the transcript, keeps them through Stop, and never sends them with a map request', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permit();
    await rename('Speaker S1', 'Mirela');
    expect(container.querySelector('[aria-label="Live transcript"]').textContent).toContain('Mirela');
    await click('Generate conversation map');
    expect(mapJSON().utterances[0]).toMatchObject({ speaker_id: 'S1', speaker_name: 'Mirela' });
    expect(mapJSON().utterances[1].speaker_name).toBeUndefined();
    await rename('Speaker S2', 'Tobin');
    expect(mapJSON().utterances[1]).toMatchObject({ speaker_id: 'S2', speaker_name: 'Tobin' });
    expect(mapJSON().full_transcript).toBe('Hello there. Again.');
    await click('Stop recording');
    expect(mapJSON().transcription_complete).toBe(true);
    expect(mapJSON().utterances.map(row => row.speaker_name)).toEqual(['Mirela', 'Tobin']);
    expect(calls()).toHaveLength(1);
    expect(calls()[0][1].body).not.toContain('Mirela');
  });

  it('restores names from a saved map and starts the next recording without them', async () => {
    const id = 'synthetic-restored';
    const bundle = generated({ recordingId: id, startedAt: 1, finalTokens: transcript.finalTokens, complete: true }).bundle;
    bundle.utterances[0] = { ...bundle.utterances[0], speaker_name: 'Mirela' };
    fixture.restored = { id, version: 1, recording: { id, startedAt: 1, transcribe: true, retention: 'local' }, transcript, map: bundle, audio: null, stage: 'stopped', updatedAt: 1, segments: [] };
    transcribe = true; window.history.replaceState(null, '', `/new?local=${id}`); await mount(true);
    expect(button('Rename Mirela')).toBeTruthy(); expect(button('Rename Speaker S2')).toBeTruthy();
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    await record('Record and transcribe'); await deliverTranscript();
    expect(button('Rename Speaker S1')).toBeTruthy(); expect(button('Rename Mirela')).toBeFalsy();
  });

  it('offers Explore map beside Start once a stopped recording has a map, behind the same leave warning', async () => {
    fixture.write = () => new Promise(() => {}); // still saving: a finished autosave would rightly end the warning
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permit();
    await click('Generate conversation map');
    expect(explore()).toBeNull();
    await click('Stop recording');
    expect(explore()).toBeTruthy();
    expect(explore().closest('footer').querySelector('button[aria-label="Start session"]')).toBeTruthy();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await act(async () => explore().click());
    expect(JSON.parse(container.querySelector('[data-testid=location]').textContent)).toBeNull();
    await act(async () => explore().click());
    const handoff = JSON.parse(container.querySelector('[data-testid=location]').textContent);
    expect(handoff.remember).toBe(false);
    expect(readGeneratedMap(handoff.generatedMapId).conversation_title).toBe('Synthetic generated recording');
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('asks before the map panel\'s own Explore button leaves an unsaved recording', async () => {
    fixture.write = () => new Promise(() => {}); // still saving: a finished autosave would rightly end the warning
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permit();
    await click('Generate conversation map'); await click('Stop recording');
    const panelExplore = () => [...tools().querySelectorAll('button')].find(element => element.textContent === 'Explore map');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    await act(async () => panelExplore().click());
    expect(JSON.parse(container.querySelector('[data-testid=location]').textContent)).toBeNull();
    await act(async () => panelExplore().click());
    expect(JSON.parse(container.querySelector('[data-testid=location]').textContent)).toMatchObject({ remember: false });
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it('stops asking once the recording is saved on this device', async () => {
    transcribe = true; generation = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await permit();
    await click('Generate conversation map'); await click('Stop recording');
    await vi.waitFor(() => expect(container.textContent).toContain('Saved on this device'), { timeout: 4000 });
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await act(async () => explore().click());
    expect(confirm).not.toHaveBeenCalled();
    expect(JSON.parse(container.querySelector('[data-testid=location]').textContent)).toMatchObject({ remember: false });
  });

  it('does not offer Explore map for a stopped recording that has no map', async () => {
    transcribe = true; await mount(); await record('Record and transcribe'); await deliverTranscript(); await click('Stop recording');
    expect(explore()).toBeNull();
  });
});

it('falls back to Soniox for live transcription when the M5 server cannot be reached, after naming both in the consent', async () => {
  transcribe = true;
  const base = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => String(path).includes('.ts.net') ? Promise.reject(new TypeError('Failed to fetch')) : base(path, options));
  await mountSites(sitesRuntime(['m5_tailnet', 'soniox']));
  await click('Start session');
  expect(destination()).toBe(TO_M5_OR_SONIOX);
  expect(container.querySelector('dialog details').textContent).toContain('Audio is sent in 6-second parts.');
  expect(container.querySelector('dialog').textContent).not.toContain('2 MiB');
  await consent(); await click('Start transcription');
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  expect(fixture.sessions).toHaveLength(1);
  expect(fixture.sessions[0].options.transcribe).toBe(true);
  expect(container.textContent).toContain('Using Soniox instead.');
  expect(container.querySelector('[role=alert]')).toBeNull();
  expect(button('Pause recording')).toBeTruthy();
  expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
});

it('does not fall back to Soniox when the consent dialog did not name it, even if Soniox becomes available before confirming', async () => {
  transcribe = false; // Soniox is not available when the dialog opens
  const base = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => String(path).includes('.ts.net') ? Promise.reject(new TypeError('Failed to fetch')) : base(path, options));
  await mountSites(sitesRuntime(['m5_tailnet', 'soniox']));
  await click('Start session');
  expect(destination()).toBe(TO_M5);
  transcribe = true; await click('Check connections'); // Soniox becomes available while the dialog is open
  await consent(); await click('Start transcription');
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  expect(fixture.sessions).toHaveLength(0);
  expect(container.textContent).not.toContain('Using Soniox instead.');
  expect(container.querySelector('[role=alert]').textContent).toMatch(/reach/i);
});

it('sends audio only to the provider the consent dialog named, even if another becomes first before confirming', async () => {
  transcribe = false; // Soniox is not available when the dialog opens, so the M5 is the live provider
  const base = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => String(path).includes('.ts.net') ? Promise.reject(new TypeError('Failed to fetch')) : base(path, options));
  await mountSites(sitesRuntime(['soniox', 'm5_tailnet']));
  await click('Start session');
  expect(destination()).toBe(TO_M5);
  await consent(); // ticked while the dialog names the M5
  transcribe = true; await click('Check connections'); // Soniox becomes available, and it is first in the order
  expect(destination()).toBe(TO_M5);
  expect(container.querySelector('dialog').textContent).not.toContain('Soniox');
  await click('Start transcription');
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  expect(fixture.sessions).toHaveLength(0); // no Soniox session: the dialog never named it
  expect(container.querySelector('[role=alert]').textContent).toMatch(/reach/i);
});

// The M5 server answers its health check and the microphone is refused, so a start gets as far as the
// server being chosen and no further. Nothing is uploaded.
function m5Reachable() {
  const base = fetch.getMockImplementation();
  fetch.mockImplementation(async (path, options) => String(path).includes('.ts.net') ? jsonResponse({ status: 'ok' }) : base(path, options));
  navigator.mediaDevices.getUserMedia.mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
}
const tsNetCalls = () => fetch.mock.calls.map(call => String(call[0])).filter(path => path.includes('.ts.net'));
const OTHER_M5 = 'https://other-mac.tail4741ad.ts.net:5443/v1/audio/transcriptions';

it('asks again when the audio would go somewhere not yet agreed to: another provider, or another M5 server', async () => {
  // Agreed earlier in this browser: Soniox only.
  localStorage.setItem('lct.recording_consent.v1', JSON.stringify({ version: 1, recipients: ['soniox'], agreedAt: 1 }));
  m5Reachable();
  // Soniox is closed, so the M5 alone would receive the audio: a new destination.
  await mountSites(sitesRuntime(['m5_tailnet', 'soniox']));
  await click('Start session');
  expect(destination()).toBe(TO_M5);
  expect(tsNetCalls()).toEqual([]);
  await consent(); await click('Start transcription');
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  expect(agreed().recipients).toEqual(['soniox', 'm5_tailnet:https://adityas-macbook-pro.tail4741ad.ts.net:5443']);
  expect(tsNetCalls().length).toBeGreaterThan(0);
  // The same M5 server again: no dialog, and the fallback to Soniox needs no new answer because both were agreed to.
  transcribe = true; await click('Check connections');
  const before = tsNetCalls().length;
  await click('Start session');
  expect(container.querySelector('dialog')).toBeNull();
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  expect(tsNetCalls().length).toBeGreaterThan(before);
  // An M5 server at another address is another destination, and the sentence shows which.
  await act(async () => root.unmount()); root = createRoot(container);
  await mountSites(sitesRuntime(['m5_tailnet'], OTHER_M5));
  await click('Start session');
  expect(destination()).toBe('Audio goes to your M5 Tailnet speech server at other-mac.tail4741ad.ts.net:5443 for live transcription.');
  expect(tsNetCalls().some(path => path.includes('other-mac'))).toBe(false);
});

it('asks again when a Soniox fallback becomes possible after only the M5 was agreed to', async () => {
  localStorage.setItem('lct.recording_consent.v1', JSON.stringify({ version: 1, recipients: ['m5_tailnet:https://adityas-macbook-pro.tail4741ad.ts.net:5443'], agreedAt: 1 }));
  transcribe = true; m5Reachable();
  await mountSites(sitesRuntime(['m5_tailnet', 'soniox']));
  await click('Start session');
  expect(destination()).toBe(TO_M5_OR_SONIOX);
  expect(tsNetCalls()).toEqual([]);
  expect(fixture.sessions).toHaveLength(0);
});

it('starts with the M5 server when it is first, without contacting Soniox', async () => {
  transcribe = true; m5Reachable();
  await mountSites(sitesRuntime(['m5_tailnet', 'soniox']));
  expect(shownVoiceService()).toBe('m5_tailnet');
  await click('Start session'); await consent(); await click('Start transcription');
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  expect(tsNetCalls().length).toBeGreaterThan(0);
  expect(fixture.sessions).toHaveLength(0); // the Soniox session class was never constructed
  expect(fetch.mock.calls.map(call => call[0])).not.toContain('/api/cloud/soniox/session');
});

it('does not leave the status on Soniox after a Soniox start fails and the M5 becomes the live provider', async () => {
  transcribe = true; fixture.failStart = 'Recording authorization failed.';
  await mountSites(sitesRuntime(['soniox', 'm5_tailnet']));
  expect(shownVoiceService()).toBe('soniox');
  await click('Start session'); await consent(); await click('Start transcription');
  expect(fixture.sessions).toHaveLength(1);
  expect(container.querySelector('[role=alert]').textContent).toBe('Recording authorization failed.');
  // The attempt failed, and Soniox is still the next provider: the status still describes Soniox.
  expect(shownVoiceService()).toBe('soniox');
  // Its check then reports the shared limit, so the M5 is what the next Start uses.
  await act(async () => fixture.report('limited'));
  expect(shownVoiceService()).toBe('m5_tailnet');
  await click('Start session');
  expect(destination()).toBe(TO_M5);
});

it('keeps the status on the provider transcribing a recording in progress, whatever becomes first meanwhile', async () => {
  transcribe = true;
  await mountSites(sitesRuntime(['soniox', 'm5_tailnet']));
  await click('Start session'); await consent(); await click('Start transcription');
  expect(button('Stop recording')).toBeTruthy();
  await act(async () => fixture.report('limited'));
  expect(shownVoiceService()).toBe('soniox');
  await click('Stop recording');
  expect(shownVoiceService()).toBe('m5_tailnet');
});

it('records to the M5 server the dialog named when Settings change the address while the dialog is open', async () => {
  m5Reachable();
  await mountSites(sitesRuntime(['m5_tailnet']));
  await click('Start session');
  expect(destination()).toBe(TO_M5);
  // Another tab saves a different address and the open page receives it. (That path, through
  // SitesRuntimeProvider's storage listener, is tested in SitesRuntimeSettings.test.jsx.)
  await mountSites(sitesRuntime(['m5_tailnet'], OTHER_M5));
  expect(destination()).toBe(TO_M5);
  await consent(); await click('Start transcription');
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  expect(tsNetCalls().length).toBeGreaterThan(0);
  expect(tsNetCalls().every(path => path.startsWith('https://adityas-macbook-pro.tail4741ad.ts.net:5443/'))).toBe(true);
  expect(agreed().recipients).toEqual(['m5_tailnet:https://adityas-macbook-pro.tail4741ad.ts.net:5443']);
  // The new address was never agreed to, so the next Start asks about it.
  await click('Start session');
  expect(destination()).toContain('at other-mac.tail4741ad.ts.net:5443');
  expect(tsNetCalls().some(path => path.includes('other-mac'))).toBe(false);
});

it('lets a later recording start after one whose start never settled was stopped', async () => {
  // A microphone prompt left unanswered: the session reports its stage and its start() never returns.
  await mount(); await record(); await click('Stop recording');
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  const Session = fixture.sessions[0].constructor;
  const start = vi.spyOn(Session.prototype, 'start').mockImplementationOnce(function () {
    this.callbacks.onStage({ stage: 'microphone', message: 'Waiting for microphone access.', startedAt: Date.now() });
    return new Promise(() => {});
  });
  await click('Start session');
  expect(fixture.sessions).toHaveLength(2);
  await act(async () => fixture.sessions[1].callbacks.onStage({ stage: 'cancelled', message: 'Recording canceled.', startedAt: Date.now() }));
  await click('Start session');
  expect(fixture.sessions).toHaveLength(3);
  expect(start).toHaveBeenCalledTimes(2);
});

it('does not treat "Soniox if my server cannot be reached" as agreement to record straight to Soniox', async () => {
  transcribe = true; m5Reachable();
  await mountSites(sitesRuntime(['m5_tailnet', 'soniox']));
  await click('Start session');
  expect(destination()).toBe(TO_M5_OR_SONIOX);
  await consent(); await click('Start transcription');
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  expect(agreed().recipients).toEqual([`m5_tailnet:https://${M5_HOST}`, 'soniox:fallback']);
  // Soniox becomes the provider every recording goes to: that was never the question.
  await act(async () => root.unmount()); root = createRoot(container);
  await mountSites(sitesRuntime(['soniox']));
  await click('Start session');
  expect(destination()).toBe('Audio goes to Soniox for live transcription.');
  expect(fixture.sessions).toHaveLength(0);
  await consent(); await click('Start transcription');
  expect(fixture.sessions).toHaveLength(1);
  expect(agreed().recipients).toEqual([`m5_tailnet:https://${M5_HOST}`, 'soniox:fallback', 'soniox']);
});

it('closes a dialog that named Soniox when Soniox closes, even though the M5 keeps transcription available', async () => {
  transcribe = true;
  await mountSites(sitesRuntime(['soniox', 'm5_tailnet']));
  await click('Start session');
  expect(destination()).toBe('Audio goes to Soniox for live transcription.');
  await act(async () => fixture.report('limited'));
  expect(container.querySelector('dialog')).toBeNull();
  expect(fixture.sessions).toHaveLength(0);
  // Start again asks about the provider that is available now.
  await click('Start session');
  expect(destination()).toBe(TO_M5);
});

it('sends the M5 server the token that was saved when Start was pressed, not one saved since', async () => {
  m5Reachable();
  const runtime = sitesRuntime(['m5_tailnet']);
  await mountSites({ ...runtime, keys: { m5_tailnet: 'token-for-the-named-server' } });
  await click('Start session');
  await mountSites({ ...sitesRuntime(['m5_tailnet'], OTHER_M5), keys: { m5_tailnet: 'token-for-another-server' } });
  await consent(); await click('Start transcription');
  await act(async () => new Promise(resolve => setTimeout(resolve, 20)));
  const m5Calls = fetch.mock.calls.filter(call => String(call[0]).includes('.ts.net'));
  expect(m5Calls.length).toBeGreaterThan(0);
  expect(m5Calls.every(call => String(call[0]).includes(M5_HOST))).toBe(true);
  expect(JSON.stringify(m5Calls.map(call => call[1]?.headers))).not.toContain('token-for-another-server');
  expect(JSON.stringify(m5Calls.map(call => call[1]?.headers))).toContain('token-for-the-named-server');
});

it('learns that its Soniox fallback is closed while the M5 is the provider shown, and stops naming it', async () => {
  transcribe = true;
  const watching = () => container.querySelector('[aria-label="Service status"]').dataset.watchSoniox;
  await mountSites(sitesRuntime(['m5_tailnet', 'soniox']));
  // The indicator shows the M5, so the page asks the status component to keep checking Soniox.
  expect(shownVoiceService()).toBe('m5_tailnet');
  expect(watching()).toBe('true');
  await click('Start session');
  expect(destination()).toBe(TO_M5_OR_SONIOX);
  await click('Cancel');
  // A used-up shared limit and paused shared calls both close Soniox.
  for (const closed of ['limited', 'paused']) {
    await act(async () => fixture.report(closed));
    await click('Start session');
    expect(destination()).toBe(TO_M5);
    await click('Cancel');
    // It opens again: the fallback is offered again without a reload.
    await act(async () => fixture.report('idle'));
    await click('Start session');
    expect(destination()).toBe(TO_M5_OR_SONIOX);
    await click('Cancel');
  }
  // Nothing to watch when Soniox is not enabled, or when it has the visitor's own key.
  await act(async () => root.unmount()); root = createRoot(container);
  await mountSites(sitesRuntime(['m5_tailnet']));
  expect(watching()).toBe('false');
  await act(async () => root.unmount()); root = createRoot(container);
  await mountSites({ ...sitesRuntime(['m5_tailnet', 'soniox']), keys: { soniox: 'personal-key' } });
  expect(watching()).toBe('false');
});

// The real browser router and jsdom's real history: Back has already moved by the time the page hears of it.
describe('Sites recording page: browser Back and Forward', () => {
  const page = () => container.querySelector('main');
  // The router hands out a new location object whenever it is told of a move, even one back to the same place.
  let routerLocation = null;
  function RouterMoves() { routerLocation = useLocation(); return null; }
  // Counted in capture, added before the page mounts: the guard hides a declined move from later listeners.
  let pops = 0;
  const countPop = () => { pops += 1; };
  beforeEach(() => window.addEventListener('popstate', countPop, true));
  afterEach(() => window.removeEventListener('popstate', countPop, true));
  async function open(entries = ['/home-a', '/home-b'], forward = null, runtime = null) {
    window.history.replaceState(null, '', entries[0]);
    await act(async () => root.render(<BrowserRouter><Routes>
      <Route path="/new" element={<SitesRuntimeContext.Provider value={runtime}><SitesNewConversation /><RouterMoves /></SitesRuntimeContext.Provider>} />
      <Route path="*" element={<>{[...entries, '/new', forward].filter(Boolean).map(to => <Link key={to} to={to}>{to}</Link>)}<output>elsewhere</output></>} />
    </Routes></BrowserRouter>));
    for (const to of [...entries.slice(1), '/new']) await act(async () => [...container.querySelectorAll('a')].find(a => a.textContent === to).click());
  }
  async function go(delta) {
    const seen = pops;
    await act(async () => { window.history.go(delta); await vi.waitFor(() => expect(pops).toBeGreaterThan(seen), { timeout: 4000, interval: 5 }); });
  }
  const returned = idx => act(async () => { await vi.waitFor(() => { expect(window.location.pathname).toBe('/new'); expect(window.history.state.idx).toBe(idx); }, { timeout: 4000 }); });

  it('asks before Back leaves a recording, and staying keeps it running on the same entry', async () => {
    await open(); await record();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const before = window.location.href, main = page(), told = routerLocation, idx = window.history.state.idx;
    await go(-1); await returned(idx);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(window.location.href).toBe(before);
    expect(page()).toBe(main);
    expect(routerLocation).toBe(told); // the router heard of neither step
    expect(fixture.sessions.at(-1).cancelled).toBe(false);
    expect(button('Stop recording')).toBeTruthy();
  });

  it('asks again on the next Back, and undoes a jump of several entries exactly', async () => {
    await open(); await record();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false), idx = window.history.state.idx;
    await go(-2); await returned(idx);
    await go(-1); await returned(idx);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(fixture.sessions.at(-1).cancelled).toBe(false);
  });

  it('asks before Forward leaves a recording', async () => {
    await open(['/home-a', '/home-b'], '/later');
    await act(async () => { window.history.pushState({ idx: window.history.state.idx + 1, key: 'later', usr: null }, '', '/later'); });
    await go(-1); await record();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false), idx = window.history.state.idx;
    await go(1); await returned(idx);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(fixture.sessions.at(-1).cancelled).toBe(false);
  });

  it('leaves when the answer is yes, and can be asked again after an earlier no', async () => {
    await open(); await record();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true), idx = window.history.state.idx;
    await go(-1); await returned(idx);
    await go(-1);
    await act(async () => { await vi.waitFor(() => expect(page()).toBeNull(), { timeout: 4000 }); });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(window.location.pathname).toBe('/home-b');
    expect(fixture.sessions.at(-1)).toMatchObject({ stops: 1, cancelled: false }); // saved here, so leaving pauses
  });

  it('asks for a stopped recording that is not saved', async () => {
    fixture.write = () => new Promise(() => {});
    await open(); await record(); await click('Stop recording');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false), idx = window.history.state.idx;
    await go(-1); await returned(idx);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('does not ask when the recording is saved or there is nothing to lose', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    await open(); await go(-1);
    await act(async () => { await vi.waitFor(() => expect(page()).toBeNull(), { timeout: 4000 }); });
    await act(async () => [...container.querySelectorAll('a')].find(a => a.textContent === '/new').click());
    await record(); await click('Stop recording');
    await vi.waitFor(() => expect(container.textContent).toContain('Saved on this device'), { timeout: 4000 });
    await go(-1);
    await act(async () => { await vi.waitFor(() => expect(page()).toBeNull(), { timeout: 4000 }); });
    expect(confirm).not.toHaveBeenCalled();
  });

  // Every state in which the page warns (warnBeforeLeaving), for each way of recording.
  async function backIsAskedOnce() {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false), main = page(), idx = window.history.state.idx;
    await go(-1); await returned(idx);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(page()).toBe(main);
  }
  const WARNED = ['microphone', 'authorizing', 'connecting', 'recording', 'finalizing', 'paused', 'stopped', 'error'];
  it.each(['Record audio locally', 'Record and transcribe'].flatMap(mode => WARNED.map(stage => [mode, stage])))('%s: asks before Back in the %s stage', async (mode, stage) => {
    transcribe = true; fixture.write = () => new Promise(() => {}); // never saved
    await open(); await record(mode);
    const session = fixture.sessions.at(-1);
    if (['paused', 'stopped', 'error'].includes(stage)) await act(async () => session.callbacks.onAudio({ blob: new Blob(['synthetic audio']), mimeType: 'audio/webm', complete: true }));
    if (stage === 'paused') await click('Pause recording');
    else await act(async () => session.callbacks.onStage({ stage, message: stage, startedAt: Date.now() }));
    await backIsAskedOnce();
    expect(session.cancelled).toBe(false);
  });

  describe('on the M5', () => {
    let track, recorders, answerHealth, answerMicrophone;
    class Recorder {
      static isTypeSupported() { return true; }
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; recorders.push(this); }
      start() { this.state = 'recording'; }
      stop() { this.state = 'inactive'; this.ondataavailable?.({ data: new Blob(['synthetic slice']) }); this.onstop?.(); }
    }
    beforeEach(() => {
      fixture.write = () => new Promise(() => {}); // never saved
      recorders = []; track = { stop: vi.fn(), addEventListener() {} };
      vi.stubGlobal('MediaRecorder', Recorder);
      const base = fetch.getMockImplementation();
      const health = new Promise(resolve => { answerHealth = () => resolve(jsonResponse({ status: 'ok' })); });
      fetch.mockImplementation(async (path, options) => !String(path).includes('.ts.net') ? base(path, options)
        : options?.method === 'POST' ? jsonResponse({ segments: [{ start: 0, end: 1, text: 'Synthetic words.', speaker: 'SPEAKER_00' }] }) : health);
      navigator.mediaDevices.getUserMedia.mockImplementation(() => new Promise(resolve => { answerMicrophone = () => resolve({ getTracks: () => [track], getAudioTracks: () => [track] }); }));
    });
    async function until(check) { await act(async () => { await vi.waitFor(check, { timeout: 4000 }); }); }
    async function reach(stage) {
      await open(undefined, undefined, sitesRuntime(['m5_tailnet']));
      await click('Start session'); await consent(); await click('Start transcription');
      await until(() => expect(container.textContent).toContain('Checking M5 Tailnet STT.'));
      if (stage === 'connecting') return;
      await act(async () => answerHealth()); await until(() => expect(answerMicrophone).toBeTruthy());
      if (stage === 'microphone') return;
      await act(async () => answerMicrophone()); await until(() => expect(recorders).toHaveLength(1));
      if (stage === 'recording') return;
      if (stage === 'finalizing') { recorders[0].stop = () => {}; await act(async () => button('Stop recording').click()); await until(() => expect(container.textContent).toContain('Finishing the last M5')); return; }
      await click(stage === 'paused' ? 'Pause recording' : 'Stop recording');
      await until(() => expect(container.textContent).toContain(stage === 'paused' ? 'Paused. Microphone off.' : 'Recording finished (M5 Tailnet).'));
    }

    it.each(['connecting', 'microphone', 'recording', 'paused', 'finalizing', 'stopped'])('asks before Back in the %s stage', async stage => {
      answerMicrophone = null;
      await reach(stage);
      await backIsAskedOnce();
    });

    it('keeps the microphone open and the slice in progress when Back is declined', async () => {
      await reach('recording');
      await backIsAskedOnce();
      expect(track.stop).not.toHaveBeenCalled();
      expect(recorders).toHaveLength(1);
      expect(recorders[0].state).toBe('recording');
      // The slice that was open then ends as usual: its words arrive and the next slice starts.
      await act(async () => recorders[0].stop());
      await until(() => expect(container.textContent).toContain('Synthetic words.'));
      expect(recorders).toHaveLength(2);
      expect(track.stop).not.toHaveBeenCalled();
    });

    it('closes the microphone when Back is accepted', async () => {
      await reach('recording');
      vi.spyOn(window, 'confirm').mockReturnValue(true);
      await go(-1);
      await until(() => expect(page()).toBeNull());
      expect(track.stop).toHaveBeenCalled();
    });
  });

  it('asks once when a link leaves the recording, and Back from there does not ask', async () => {
    await open(); await record();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true), session = fixture.sessions.at(-1);
    await act(async () => container.querySelector('a[aria-label="Back to home"]').click());
    expect(page()).toBeNull();
    expect(session).toMatchObject({ stops: 1, cancelled: false });
    await go(-1); await returned(window.history.state.idx);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('asks once when Explore map leaves an unsaved recording', async () => {
    fixture.write = () => new Promise(() => {});
    transcribe = true; generation = true; await open(); await record('Record and transcribe'); await deliverTranscript();
    await act(async () => container.querySelector('[aria-label="Conversation map"] input').click());
    await click('Generate conversation map'); await click('Stop recording');
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await act(async () => button('Explore map').click());
    expect(window.location.pathname).toBe('/view');
    expect(page()).toBeNull();
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe('Shared M5 Library export', () => {
  const bridge = 'https://adityas-macbook-pro.tail4741ad.ts.net:5449';
  async function startLocal(retention) {
    localStorage.setItem('lct.conversation_retention.v1', retention);
    const runtime = sitesRuntime([]);
    runtime.preferences.talkMapBridgeUrl = bridge;
    runtime.keys.talkmap_bridge = 'synthetic-bridge';
    const prior = fetch.getMockImplementation();
    const calls = [];
    let id;
    fetch.mockImplementation(async (url, init = {}) => {
      if (!String(url).startsWith(bridge)) return prior(url, init);
      calls.push([url, init]);
      if (init.method === 'POST') id = JSON.parse(init.body).id.toUpperCase();
      return jsonResponse({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true, id, bytes: init.body?.size });
    });
    await mountSites(runtime);
    await chooseTranscription(false); await click('Start session');
    expect(destination()).toContain('Audio stays in this browser.');
    await consent(); await click('Start recording');
    return calls;
  }

  it.each(['local', 'ephemeral'])('keeps %s audio here until a separate send to the named destination', async retention => {
    const calls = await startLocal(retention);
    await click('Stop recording');
    await click('More options'); await click('Files & export');
    expect(calls).toEqual([]);
    await click(`Send audio and recording details to the shared M5 Library at ${bridge}`);
    const id = JSON.parse(calls[1][1].body).id;
    expect(calls.map(([url, init]) => [url, init.method])).toEqual([
      [`${bridge}/health`, 'GET'],
      [`${bridge}/api/v1/sessions`, 'POST'],
      [`${bridge}/api/v1/sessions/${id.toUpperCase()}/audio`, 'PUT'],
    ]);
    expect(await readFile(calls[2][1].body)).toBe('synthetic audio');
    expect(container.textContent).toContain('Sent to the shared M5 Library');
  });

  it('never sends just the last stretch after Resume if the parts cannot be joined', async () => {
    const calls = await startLocal('local');
    await click('Pause recording'); await click('Resume recording'); await click('Stop recording');
    await click('More options'); await click('Files & export');
    await click(`Send audio and recording details to the shared M5 Library at ${bridge}`);
    expect(container.textContent).toContain('Nothing was sent');
    expect(calls).toEqual([]);
  });
});

// Test intent: TalkMap live capture stays opt-in (no unsolicited probes), rejects unauthenticated
// bridges, names every destination in consent (never Soniox), sends nothing on cancel, and freezes
// the consented bridge URL/token across settings changes.
describe('TalkMap recording consent integration', () => {
  const bridge = 'https://adityas-macbook-pro.tail4741ad.ts.net:5449';
  const m5First = 'https://first-mac.tail4741ad.ts.net:5443/v1/audio/transcriptions';
  const m5Second = 'https://second-mac.tail4741ad.ts.net:5443/v1/audio/transcriptions';

  it('contacts no helper on mount or general service refresh; token_required and offline refuse opt-in', async () => {
    transcribe = true;
    const runtime = sitesRuntime(['soniox']);
    runtime.preferences.talkMapBridgeUrl = bridge;
    const prior = fetch.getMockImplementation();
    fetch.mockImplementation(async (url, init = {}) => {
      if (url === `${bridge}/health`) return jsonResponse({ ok: true, service: 'TalkMap', authRequired: true, authenticated: false });
      return prior(url, init);
    });
    await mountSites(runtime);
    await click('More options'); await click('Settings');
    await click('Check connections');
    expect(fetch.mock.calls.some(([url]) => String(url).startsWith(bridge) || String(url).startsWith('http://127.0.0.1:8789'))).toBe(false);
    await click('Connect TalkMap Mac helper');
    expect(fetch.mock.calls.filter(([url]) => url === `${bridge}/health`)).toHaveLength(1);
    expect(container.textContent).toContain('TalkMap bridge requires a token');
    expect(container.textContent).not.toContain('Use TalkMap Mac helper (Mic + System Audio)');
    expect(fetch.mock.calls.filter(([url, opts]) => String(url).startsWith(bridge) && opts?.method === 'POST')).toHaveLength(0);
  });

  async function connectHelper(runtime, handler) {
    const prior = fetch.getMockImplementation();
    const bridgeCalls = [];
    fetch.mockImplementation(async (url, init = {}) => {
      if (!String(url).startsWith(bridge)) return prior(url, init);
      bridgeCalls.push([url, init]);
      return handler(String(url), init);
    });
    await mountSites(runtime);
    await click('More options'); await click('Settings');
    await click('Connect TalkMap Mac helper');
    const helper = [...container.querySelectorAll('label')].find(label => label.textContent.includes('Use TalkMap Mac helper'));
    expect(helper).toBeTruthy();
    await act(async () => helper.querySelector('input').click());
    await click('Close tools');
    return bridgeCalls;
  }

  function capableMac() {
    let capture = null;
    return (url, init) => {
      if (url === `${bridge}/health`) return jsonResponse({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true, capabilities: ['capture_id_v1'], captureEpoch: 'e1' });
      const body = init.body ? JSON.parse(init.body) : {};
      if (url === `${bridge}/api/v2/capture/operations`) return jsonResponse({ ok: true, operationId: 'op-1', expiresInMs: 60000 });
      if (url === `${bridge}/api/v2/capture/start`) {
        capture = { sessionId: 'cap-1', operationId: body.operationId };
        return jsonResponse({ ...capture, isRecording: true, finalTokens: [], partialTokens: [] });
      }
      if (url === `${bridge}/api/v2/capture/stop`) return jsonResponse({ sessionId: body.sessionId, isRecording: false, finalTokens: [], partialTokens: [] });
      if (url.endsWith('/audio')) {
        // A whole 16 kHz mono PCM WAV with 4 samples.
        const bytes = new Uint8Array(52);
        const view = new DataView(bytes.buffer);
        const put = (at, text) => [...text].forEach((c, i) => { bytes[at + i] = c.charCodeAt(0); });
        put(0, 'RIFF'); view.setUint32(4, 44, true); put(8, 'WAVE'); put(12, 'fmt '); view.setUint32(16, 16, true);
        view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 16000, true); view.setUint32(28, 32000, true);
        view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, 'data'); view.setUint32(40, 8, true);
        return new Response(bytes, { status: 200, headers: { 'X-TalkMap-Session-Id': 'cap-1' } });
      }
      return jsonResponse({ sessionId: capture?.sessionId, isRecording: true, finalTokens: [], partialTokens: [] });
    };
  }

  // Live capture is gated on TalkMap's capture_id_v1 (owner decision 2026-12-22): it is off until
  // the person opts in, and a TalkMap that does not list the protocol is sent no capture command.
  it('leaves the TalkMap helper off by default and sends no capture command to a TalkMap without capture_id_v1', async () => {
    transcribe = true;
    const runtime = sitesRuntime(['soniox'], m5First);
    runtime.preferences.talkMapBridgeUrl = bridge;
    runtime.keys.talkmap_bridge = 'frozen-bridge-token';
    const capable = capableMac();
    const old = (url, init) => (url === `${bridge}/health`
      ? jsonResponse({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true, capabilities: ['mic', 'shared_library_rw'] })
      : capable(url, init));
    const prior = fetch.getMockImplementation();
    const calls = [];
    fetch.mockImplementation(async (url, init = {}) => {
      if (!String(url).startsWith(bridge)) return prior(url, init);
      calls.push([String(url), init]);
      return old(String(url), init);
    });
    await mountSites(runtime);
    await click('More options'); await click('Settings');
    await click('Connect TalkMap Mac helper');
    const helper = [...container.querySelectorAll('label')].find(label => label.textContent.includes('Use TalkMap Mac helper'));
    expect(helper.querySelector('input').checked).toBe(false);
    await act(async () => helper.querySelector('input').click());
    await click('Close tools');
    await click('Start session');
    await consent();
    await click('Start transcription');
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(calls.filter(([url]) => url.includes('/api/v2/capture/'))).toEqual([]);
    expect(container.textContent).toContain('Update TalkMap');
  });

  it('names authenticated TalkMap bridge and M5 diarizer in consent, sends nothing on cancel, and starts with the connected token', async () => {
    transcribe = true;
    const runtime = sitesRuntime(['soniox'], m5First);
    runtime.preferences.talkMapBridgeUrl = bridge;
    runtime.keys.talkmap_bridge = 'frozen-bridge-token';
    const calls = await connectHelper(runtime, capableMac());
    const commands = () => calls.filter(([url]) => url.includes('/api/v2/capture/'));

    await click('Start session');
    expect(destination()).toContain(bridge);
    expect(destination()).toContain('https://first-mac.tail4741ad.ts.net:5443');
    expect(destination()).not.toContain('Soniox');
    await click('Cancel');
    expect(commands()).toEqual([]);

    await click('Start session');
    runtime.preferences.m5TailnetUrl = m5Second;
    await consent();
    await click('Start transcription');
    const start = commands().find(([url]) => url === `${bridge}/api/v2/capture/start`);
    expect(start[1].headers.Authorization).toBe('Bearer frozen-bridge-token');
    expect(start[1].redirect).toBe('error');
    await click('Stop recording');
    const stop = commands().find(([url]) => url === `${bridge}/api/v2/capture/stop`);
    expect(JSON.parse(stop[1].body)).toEqual({ sessionId: 'cap-1' });
    expect(container.textContent).not.toContain('may still be recording');
  });

  // The old pairing must not start a capture after the token or address changed.
  it('drops the connection when the bridge token changes, so a new capture cannot use the old token', async () => {
    transcribe = true;
    const runtime = sitesRuntime(['soniox'], m5First);
    runtime.preferences.talkMapBridgeUrl = bridge;
    runtime.keys.talkmap_bridge = 'old-token';
    const calls = await connectHelper(runtime, capableMac());
    runtime.keys = { ...runtime.keys, talkmap_bridge: 'new-token' };
    await mountSites(runtime);
    await click('More options'); await click('Settings');
    expect(container.textContent).not.toContain('Use TalkMap Mac helper (Mic + System Audio)');
    expect(calls.some(([url]) => url.includes('/capture/start'))).toBe(false);
  });

  it.each([
    ['the token is replaced', runtime => ({ ...runtime, keys: { ...runtime.keys, talkmap_bridge: 'new-token' } })],
    ['the token is removed', runtime => ({ ...runtime, keys: {} })],
    ['the address changes', runtime => ({ ...runtime, preferences: { ...runtime.preferences, talkMapBridgeUrl: 'https://other-mac.tail4741ad.ts.net:5449' } })],
  ])('closes an open consent dialog that named the Mac when %s, and starts nothing', async (label, change) => {
    transcribe = true;
    const runtime = sitesRuntime(['soniox'], m5First);
    runtime.preferences.talkMapBridgeUrl = bridge;
    runtime.keys.talkmap_bridge = 'old-token';
    const calls = await connectHelper(runtime, capableMac());
    await click('Start session');
    expect(destination()).toContain(bridge);
    await mountSites(change(runtime));
    expect(container.querySelector('#recording-consent-destination')).toBeNull();
    expect(calls.some(([url]) => url.includes('/session/start') || url.includes('/capture/start'))).toBe(false);
  });

  it('refuses live capture through a TalkMap that cannot scope Stop to one recording', async () => {
    transcribe = true;
    const runtime = sitesRuntime(['soniox'], m5First);
    runtime.preferences.talkMapBridgeUrl = bridge;
    runtime.keys.talkmap_bridge = 'token';
    const calls = await connectHelper(runtime, url => (url === `${bridge}/health`
      ? jsonResponse({ ok: true, service: 'TalkMap', authRequired: true, authenticated: true, capabilities: ['mic'] })
      : jsonResponse({ ok: true })));
    await click('Start session');
    await consent();
    await click('Start transcription');
    expect(calls.some(([url]) => url.includes('/capture/start'))).toBe(false);
    expect(container.textContent).toContain('Update TalkMap');
  });
});
