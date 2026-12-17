import { useEffect, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { voiceIdentityOrigin, voiceIdentityRequest } from '../../services/cloud/voiceIdentity.js';

const button = 'min-h-11 rounded-md border border-slate-300 bg-white px-3 text-sm disabled:opacity-50';
const field = 'min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-sm';
const speakerTitle = (names, speaker) => names[speaker] || `Speaker ${speaker}`;

export function VoiceSampleConsent({ checked, disabled, onChange }) {
  return <label className="flex items-start gap-2 text-sm leading-6 text-slate-700">
    <input type="checkbox" className="mt-1.5" checked={checked} disabled={disabled}
      onChange={event => onChange(event.target.checked)} />
    I have permission to prepare voice samples for this conversation on my M5. I’ll choose what to check or save in Indra’s Net.
  </label>;
}

VoiceSampleConsent.propTypes = { checked: PropTypes.bool, disabled: PropTypes.bool, onChange: PropTypes.func.isRequired };

export default function VoiceIdentityPanel({ recordingId, samples, transcript, speakerNames, onRename }) {
  const namedSpeakers = new Set(transcript.finalTokens.map(token => token.speaker));
  const choices = [...namedSpeakers].filter(speaker => samples[speaker] || speakerNames[speaker]);
  const [source, setSource] = useState('');
  const capture = source ? { capture: { recording_id: recordingId, app: 'threads', context: source } } : {};
  const [selected, setSelected] = useState('');
  const speaker = choices.includes(selected) ? selected : choices[0];
  const [address, setAddress] = useState('');
  const [token, setToken] = useState('');
  const [lookups, setLookups] = useState([]);
  const [target, setTarget] = useState(null);
  const [message, setMessage] = useState('');
  const [allowMismatch, setAllowMismatch] = useState(false);
  const [saved, setSaved] = useState({});
  const [busy, setBusy] = useState(false);
  const operation = useRef(null);
  useEffect(() => () => { operation.current?.abort(); }, []);

  const origin = voiceIdentityOrigin(address);
  const name = speakerNames[speaker]?.trim();
  const canCall = Boolean(origin && token.trim() && speaker && !busy);
  const existing = saved[speaker];
  const vector = samples[speaker];
  const sourceRef = `${recordingId}:${speaker}`;
  const clearSelection = () => {
    setLookups([]); setTarget(null); setMessage(''); setAllowMismatch(false);
  };

  async function call(route, body, onResult) {
    if (!canCall || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true); setMessage('');
    try {
      const result = await voiceIdentityRequest({ origin, token, route, body, signal: controller.signal });
      if (!controller.signal.aborted) onResult(result);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error.code === 'voice_differs') {
        setAllowMismatch(true);
        setMessage('This sample sounds different from the contact’s saved voice. Save it only if you are sure.');
      } else {
        setMessage('Voice access is unavailable. You can still rename speakers here.');
      }
    } finally {
      if (operation.current === controller) operation.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const acceptContacts = field => result => {
    const contacts = Array.isArray(result[field]) ? result[field] : [];
    setLookups(contacts);
    if (!contacts.length) setMessage('No matching contacts.');
  };
  const selectContact = contact => {
    onRename(speaker, contact.display_name);
    setTarget({ contact_id: contact.contact_id, label: contact.display_name });
    setAllowMismatch(false); setMessage('');
  };
  function save() {
    const { model_id, embedding, solo_seconds, cohesion } = vector;
    const contact = target.contact_id ? { contact_id: target.contact_id } : { new_contact: target.new_contact };
    void call('enroll', {
      ...contact, ...capture, model_id, embedding, solo_seconds, cohesion,
      source_ref: sourceRef, confirmed: true, allow_mismatch: allowMismatch,
    }, result => {
      setSaved(previous => ({ ...previous, [speaker]: { id: result.sample_id, origin } }));
      setMessage(`Voice sample saved for ${result.display_name}.`);
      setAllowMismatch(false);
    });
  }
  function revoke() {
    void call('revoke', { sample_id: existing.id }, () => {
      setSaved(previous => ({ ...previous, [speaker]: { ...existing, revoked: true } }));
      setTarget(null); setMessage('Voice sample revoked.');
    });
  }
  function findSaved() {
    void call('sample', { source_ref: sourceRef }, ({ sample }) => {
      if (!sample) { setMessage('No voice sample is saved for this speaker in this recording.'); return; }
      setSaved(previous => ({ ...previous, [speaker]: { id: sample.sample_id, origin, revoked: sample.revoked } }));
      setMessage(sample.revoked ? 'This voice sample was revoked.' : `Voice sample saved for ${sample.display_name}.`);
    });
  }

  if (!recordingId || !choices.length) return null;
  return <details className="max-h-[40vh] shrink-0 overflow-y-auto border-t border-slate-200 px-5 text-slate-800">
    <summary className="cursor-pointer py-3 text-sm font-medium">Voice profiles</summary>
    <div className="mx-auto max-w-xl space-y-3 pb-4">
      <label className="block text-sm">Speaker
        <select className={field} value={speaker} disabled={busy}
          onChange={event => { setSelected(event.target.value); setSource(''); clearSelection(); }}>
          {choices.map(id => <option key={id} value={id}>{speakerTitle(speakerNames, id)}</option>)}
        </select>
      </label>
      {vector && <label className="block text-sm">Voice source
        <select aria-label="Voice source" className={field} value={source} disabled={busy}
          onChange={event => { setSource(event.target.value); clearSelection(); }}>
          <option value="">Don’t share source</option>
          <option value="room_mic">In person · room microphone</option>
          <option value="system_audio">Call · system audio</option>
          <option value="speaker_playback">Call · loudspeaker picked up by mic</option>
          <option value="phone_recorder">Phone recorder</option>
          <option value="local_mic">Local microphone</option>
          <option value="unknown">Unknown or mixed</option>
        </select>
        {source && <span>Checking or saving sends this source and recording ID to Indra’s Net.</span>}
      </label>}
      <label className="block text-sm">Indra’s Net Tailnet address
        <input className={field} type="url" value={address} disabled={busy}
          onChange={event => { setAddress(event.target.value); clearSelection(); }} />
      </label>
      <label className="block text-sm">Voice access token
        <input className={field} type="password" autoComplete="off" value={token} disabled={busy}
          onChange={event => { setToken(event.target.value); clearSelection(); }} />
      </label>
      <div className="flex flex-wrap gap-2">
        {vector && <button className={button} type="button" disabled={!canCall}
          onClick={() => void call('match', { ...capture, model_id: vector.model_id, embedding: vector.embedding }, acceptContacts('matches'))}>Check voice matches</button>}
        {!existing && name && <button className={button} type="button" disabled={!canCall} onClick={findSaved}>Look up saved voice sample</button>}
        {vector && name && <button className={button} type="button" disabled={!canCall}
          onClick={() => void call('contacts', { query: name }, acceptContacts('contacts'))}>Find “{name}” in contacts</button>}
        {vector && name && !existing && <button className={button} type="button" disabled={busy}
          onClick={() => { setTarget({ new_contact: name, label: name }); setAllowMismatch(false); setMessage(''); }}>Create a contact for “{name}”</button>}
      </div>
      {!!lookups.length && <ul className="space-y-1 text-sm">
        {lookups.map(contact => <li key={contact.contact_id}>
          <button className={button} type="button" disabled={busy} onClick={() => selectContact(contact)}>Use {contact.display_name}
            {Number.isFinite(contact.similarity) ? ` · ${contact.similarity.toFixed(2)}` : ''}
          </button>
        </li>)}
      </ul>}
      {vector && target && target.label === name && !existing && <button className={button} type="button" disabled={!canCall} onClick={save}>
        {allowMismatch ? 'Save anyway' : target.new_contact ? `Create contact and save voice for ${target.label}` : `Save voice for ${target.label}`}
      </button>}
      {existing && !existing.revoked && <button className={button} type="button"
        disabled={!canCall || origin !== existing.origin} onClick={revoke}>Revoke saved voice sample</button>}
      {message && <p className="text-sm text-slate-600" role="status">{message}</p>}
    </div>
  </details>;
}

VoiceIdentityPanel.propTypes = {
  recordingId: PropTypes.string, samples: PropTypes.object.isRequired, transcript: PropTypes.object.isRequired,
  speakerNames: PropTypes.object.isRequired, onRename: PropTypes.func.isRequired,
};
