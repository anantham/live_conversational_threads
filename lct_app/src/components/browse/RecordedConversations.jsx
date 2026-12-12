import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Laptop, Mic, Trash2 } from 'lucide-react';
import { listLocalConversations, deleteLocalConversation } from '../../services/cloud/localConversationStore.js';
import { fetchTalkMapThreadsArtifact, listTalkMapSessions, probeTalkMapBridge } from '../../services/cloud/talkMapLocalLiveSession.js';
import { validateThreadsArtifact } from '../../services/threadsArtifact.js';

export default function RecordedConversations() {
  const [records, setRecords] = useState(null), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [macSessions, setMacSessions] = useState([]);
  const [macConnecting, setMacConnecting] = useState(false), [macConnected, setMacConnected] = useState(false), [macError, setMacError] = useState('');
  const [openingId, setOpeningId] = useState(null);
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    listLocalConversations().then(
      rows => { if (active) { setRecords(rows); setError(''); } },
      () => { if (active) setError('Could not read recordings saved in this browser.'); },
    );
    return () => { active = false; };
  }, [retry]);

  async function connectMacLibrary() {
    if (macConnecting) return;
    setMacConnecting(true); setMacError('');
    try {
      const status = await probeTalkMapBridge();
      if (!status.ok) {
        setMacConnected(false); setMacSessions([]);
        setMacError('TalkMap Mac helper is unavailable. Open it on this Mac, then connect again.');
        return;
      }
      const rows = await listTalkMapSessions({ url: status.url });
      setMacSessions(rows); setMacConnected(true);
    } finally { setMacConnecting(false); }
  }

  async function remove(record) {
    if (!window.confirm(`Remove “${record.title}” and its audio from this device? This cannot be undone. Cloud copies are not affected.`)) return;
    try { await deleteLocalConversation(record.id); setRecords(rows => rows.filter(row => row.id !== record.id)); }
    catch (failure) { setError(failure?.code === 'legacy_cache_busy' ? failure.message : 'Could not remove this recording. Its saved copy may still be present.'); }
  }

  async function openMacSession(session) {
    if (!macConnected || openingId) return;
    setOpeningId(session.id);
    setError('');
    try {
      const raw = await fetchTalkMapThreadsArtifact(session.id);
      const threadsBundle = validateThreadsArtifact(raw);
      navigate('/view', { state: { threadsBundle, sourceName: `${session.title || session.id}.threads` } });
    } catch (failure) {
      setError(`Could not open TalkMap session: ${String(failure?.message || failure)}`);
    } finally {
      setOpeningId(null);
    }
  }

  return <section className="mx-auto mb-8 max-w-2xl" aria-label="Recorded on this device"><h2 className="text-base font-semibold text-slate-800">Recorded on this device</h2>
    <p className="mt-2 text-xs leading-5 text-slate-500">Audio, transcripts and maps saved in this browser{macSessions.length ? ' and locally via TalkMap on this Mac' : ''}. Clearing site data removes browser copies; download anything you want to keep elsewhere.</p>
    <button type="button" className="mt-3 min-h-11 text-xs underline" disabled={macConnecting} onClick={() => void connectMacLibrary()}>
      {macConnecting ? 'Connecting to TalkMap…' : macConnected ? 'Refresh TalkMap Mac library' : 'Connect TalkMap Mac library'}
    </button>
    {macError && <p role="status" className="mt-1 text-xs text-slate-600">{macError}</p>}
    {error && <p role="alert" className="mt-3 text-sm text-rose-800">{error} <button className="min-h-11 underline" onClick={() => setRetry(v => v + 1)}>Retry local library</button></p>}
    {!records && !error && <p className="mt-4 text-sm">Loading recordings…</p>}
    {records?.length === 0 && macSessions.length === 0 && <p className="mt-4 text-sm text-slate-500">No recordings saved here yet. <Link className="underline" to="/new">Start a conversation</Link></p>}
    <ul className="mt-4 space-y-2">
      {macSessions.map(session => (
        <li key={`mac-${session.id}`} className="flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/30 p-3">
          <button
            type="button"
            disabled={openingId === session.id}
            onClick={() => void openMacSession(session)}
            className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left"
          >
            <Laptop className="shrink-0 text-indigo-500" size={18} aria-hidden="true" />
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium text-slate-900">{session.title || 'TalkMap Session'}</span>
              <span className="mt-1 block text-xs text-slate-500">
                {new Date(session.updatedAt || session.startedAt).toLocaleString()} · TalkMap Mac · {session.utteranceCount} turns · {session.threadCount} threads{session.llmModel ? ` · ${session.llmModel}` : ''}
              </span>
            </span>
          </button>
        </li>
      ))}
      {records?.map(record => <li key={record.id} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-3"><Link className="flex min-h-11 min-w-0 flex-1 items-center gap-3" to={`/new?local=${encodeURIComponent(record.id)}`}><Mic className="shrink-0 text-slate-400" size={18} aria-hidden="true" /><span className="min-w-0"><span className="block truncate text-sm font-medium">{record.title}</span><span className="mt-1 block text-xs text-slate-500">{new Date(record.updatedAt).toLocaleString()} · {record.stage === 'stopped' ? 'Finished' : 'Recovered or paused'}</span></span></Link><button className="flex min-h-11 min-w-11 items-center justify-center rounded hover:bg-rose-50" aria-label={`Remove ${record.title} from this device`} onClick={() => void remove(record)}><Trash2 size={16} aria-hidden="true" /></button></li>)}
    </ul>
  </section>;
}
