import { useEffect, useMemo, useRef, useState } from 'react';
import PropTypes from 'prop-types';
import { Link } from 'react-router-dom';
import PrivateRetentionNotice from '../PrivateRetentionNotice.jsx';
import { formatBytes, PRIVATE_FILE_MAX_BYTES } from '../../services/privateFiles.js';
import { prepareRecordingAudio, recordingAudioName, recordingAudioPlan, startDownload } from '../../services/cloud/recordingAudioFiles.js';
const button = 'inline-flex min-h-11 items-center justify-center rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium disabled:opacity-50';

/** Each stored part with its own player. A live recording has one part per six seconds, so this renders only when asked for. */
function AudioParts({ localOnly, parts, recordingId, privateEnabled, busy, onPrivateSave }) {
  const [files, setFiles] = useState([]), urls = useRef(new Map());
  useEffect(() => { const cache = urls.current; return () => { for (const url of cache.values()) URL.revokeObjectURL(url); cache.clear(); }; }, []);
  useEffect(() => {
    const next = parts.map((segment, i) => {
      if (!urls.current.has(segment.blob)) urls.current.set(segment.blob, URL.createObjectURL(segment.blob));
      return { ...segment, url: urls.current.get(segment.blob), file: new File([segment.blob], recordingAudioName(recordingId, segment.mimeType, i, parts.length), { type: segment.mimeType }) };
    });
    const retained = new Set(parts.map(part => part.blob));
    for (const [blob, url] of urls.current) if (!retained.has(blob)) { URL.revokeObjectURL(url); urls.current.delete(blob); }
    setFiles(next);
  }, [parts, recordingId]);
  return files.map((item, i) => <div className="mt-4" key={item.number ?? i}>{files.length > 1 && <h3 className="text-sm">Part {i + 1}</h3>}<audio className="mt-2 w-full" controls preload={files.length > 1 ? 'none' : undefined} src={item.url} aria-label={`Recorded audio part ${i + 1}`} /><div className="mt-3 flex flex-wrap gap-3"><a className={button} href={item.url} download={item.file.name}>Download audio{files.length > 1 ? ` part ${i + 1}` : ''}</a>{!localOnly && <button className={button} aria-describedby="audio-private-retention" disabled={!privateEnabled || busy} onClick={() => onPrivateSave(item.file, 'Audio')}>Save audio privately{files.length > 1 ? ` · part ${i + 1}` : ''}</button>}</div></div>);
}

/** Several parts as one file, prepared when asked for: during a recording a new part arrives every few seconds. */
function JoinedAudio(props) {
  const { localOnly, recordingId, privateEnabled, busy, onPrivateSave, plan } = props;
  const [preparing, setPreparing] = useState(false), [message, setMessage] = useState(''), [open, setOpen] = useState(false);
  const page = useRef(null), running = useRef(false);
  useEffect(() => {
    const current = { urls: [] };
    page.current = current; running.current = false; setPreparing(false); setMessage(''); setOpen(false);
    return () => { page.current = null; for (const url of current.urls) URL.revokeObjectURL(url); };
  }, [recordingId]);
  async function prepare(deliver) {
    const current = page.current;
    if (!current || running.current) return;
    running.current = true; setPreparing(true); setMessage('');
    let outcome = '';
    try {
      const file = await prepareRecordingAudio(plan, { keepGoing: () => page.current === current });
      if (page.current === current) outcome = deliver(file, current) || file.notice;
    } catch (error) {
      if (page.current === current) console.warn('[RecordingAudio] The audio could not be prepared:', error?.message || error);
      outcome = 'The audio could not be prepared. Nothing was downloaded or saved. Try again, or use the separate parts.';
    }
    if (page.current !== current) return;
    running.current = false; setPreparing(false); setMessage(outcome);
  }
  const download = ({ blob, name }, current) => { current.urls.push(startDownload(blob, name)); };
  const save = ({ blob, name, zipped }) => {
    if (zipped) return 'The parts could not be joined into one recording, and private storage does not take zip files. Save the separate parts instead.';
    if (blob.size > PRIVATE_FILE_MAX_BYTES) return `This recording is ${formatBytes(blob.size)} and private storage takes at most ${formatBytes(PRIVATE_FILE_MAX_BYTES)} per file. Nothing was sent. Download it, or save the separate parts.`;
    onPrivateSave(new File([blob], name, { type: blob.type }), 'Audio');
    return '';
  };
  return <>
    <div className="mt-4 flex flex-wrap gap-3">
      <button className={button} aria-disabled={preparing || undefined} onClick={() => void prepare(download)}>{plan.kind === 'zip' ? `Download audio (zip of ${plan.parts.length} parts)` : 'Download audio'}</button>
      {!localOnly && plan.kind !== 'zip' && <button className={button} aria-describedby="audio-private-retention" disabled={!privateEnabled || busy} aria-disabled={preparing || undefined} onClick={() => void prepare(save)}>Save audio privately</button>}
    </div>
    <p role="status" className="text-sm text-slate-600">{preparing ? 'Preparing the audio…' : ''}</p>
    {message && <p role="alert" className="mt-2 text-sm">{message}</p>}
    <details className="mt-3" open={open} onToggle={event => setOpen(event.currentTarget.open)}><summary className="min-h-11 cursor-pointer text-sm">Separate parts ({plan.parts.length})</summary>{open && <AudioParts {...props} parts={plan.parts} />}</details>
  </>;
}

export default function RecordingAudioFiles({ localOnly = false, retention = 'ephemeral', audio, recordingId, privateEnabled, busy, onPrivateSave }) {
  const plan = useMemo(() => audio && recordingAudioPlan(recordingId, audio.segments || [audio]), [audio, recordingId]);
  if (!audio) return null;
  const shared = { localOnly, recordingId, privateEnabled, busy, onPrivateSave };
  return <section className="mt-6" aria-label="Recorded audio"><h2 className="text-lg font-medium">Your audio</h2>
    <p className="mt-2 text-sm text-slate-600">{audio.complete ? 'Captured audio preserved.' : 'Partial audio preserved.'} {retention === 'local' ? 'Browser saving status appears above.' : 'This copy is only in this tab.'}{plan?.kind === 'joined' && ` It was recorded in ${plan.parts.length} parts and downloads as one file.`}{plan?.kind === 'zip' && ` It was recorded in ${plan.parts.length} parts, which this browser's format keeps separate.`}</p>
    {!localOnly && <PrivateRetentionNotice id="audio-private-retention" />}
    {plan && (plan.kind === 'file' ? <AudioParts {...shared} parts={plan.parts} /> : <JoinedAudio {...shared} plan={plan} />)}
    {!localOnly && !privateEnabled && <p className="mt-3 text-sm text-slate-600">Personal cloud uploads are still being connected. You can keep or download this local recording.</p>}{!localOnly && <Link className="mt-4 inline-block text-sm underline" to="/private-files">Browse your private files</Link>}
  </section>;
}
const shared = { localOnly: PropTypes.bool, recordingId: PropTypes.string, privateEnabled: PropTypes.bool, busy: PropTypes.bool, onPrivateSave: PropTypes.func.isRequired };
AudioParts.propTypes = { ...shared, parts: PropTypes.arrayOf(PropTypes.object).isRequired };
JoinedAudio.propTypes = { ...shared, plan: PropTypes.object.isRequired };
RecordingAudioFiles.propTypes = { ...shared, audio: PropTypes.object, retention: PropTypes.string };
