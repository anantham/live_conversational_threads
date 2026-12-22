import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Check, Laptop, Mic, Pencil, RefreshCw, Trash2, Volume2, X } from 'lucide-react';
import { useSitesRuntime } from '../../contexts/SitesRuntimeContext.js';
import { listLocalConversations, deleteLocalConversation } from '../../services/cloud/localConversationStore.js';
import { TALKMAP_BRIDGE_CREDENTIAL_ID } from '../../services/cloud/sitesProviderPreferences.js';
import {
  deleteTalkMapSession,
  fetchTalkMapSessionAudioBlob,
  fetchTalkMapThreadsArtifact,
  listTalkMapSessions,
  probeTalkMapBridge,
  renameTalkMapSession,
} from '../../services/cloud/talkMapLocalLiveSession.js';
import { DEFAULT_TALKMAP_TAILNET_BRIDGE_URL, normalizeTalkMapBridgeUrl } from '../../services/tailnetEndpoint.js';
import { validateThreadsArtifact } from '../../services/threadsArtifact.js';

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return mins > 0 ? `${mins}m ${secs}s` : `${secs}s`;
}

function formatDate(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
}

export default function RecordedConversations() {
  const runtime = useSitesRuntime();
  // A library row and its controls belong only to the pairing that listed it.
  const pairing = JSON.stringify([runtime?.preferences?.talkMapBridgeUrl,
    runtime?.catalogRecords?.[TALKMAP_BRIDGE_CREDENTIAL_ID]?.revision,
    Boolean(runtime?.keys?.[TALKMAP_BRIDGE_CREDENTIAL_ID])]);
  return <RecordingsForPairing key={pairing} />;
}

function RecordingsForPairing() {
  const runtime = useSitesRuntime();
  const navigate = useNavigate();
  const lifetime = useRef(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const [records, setRecords] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  // Shared M5 TalkMap Library state
  const [m5Sessions, setM5Sessions] = useState([]);
  const [m5Status, setM5Status] = useState('idle'); // idle | loading | connected | token_required | offline
  const [m5Url, setM5Url] = useState('');
  const [m5Notice, setM5Notice] = useState('');
  const [openingId, setOpeningId] = useState(null);
  const [renamingId, setRenamingId] = useState(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [mutatingId, setMutatingId] = useState(null);

  const configuredBridgeUrl = normalizeTalkMapBridgeUrl(runtime?.preferences?.talkMapBridgeUrl || DEFAULT_TALKMAP_TAILNET_BRIDGE_URL);
  const bridgeToken = runtime?.keys?.[TALKMAP_BRIDGE_CREDENTIAL_ID] || '';
  const credentialsReady = runtime ? runtime.credentialsReady !== false : true;

  useEffect(() => {
    let active = true;
    listLocalConversations().then(
      rows => { if (active) { setRecords(rows); setError(''); } },
      () => { if (active) setError('Could not read recordings saved in this browser.'); },
    );
    return () => { active = false; };
  }, [retry]);

  const loadM5Library = useCallback(async () => {
    const { signal } = lifetime.current;
    setM5Status('loading');
    setM5Notice('');
    try {
      // Connect, list and mutate only the selected library, including from localhost.
      const probe = configuredBridgeUrl && await probeTalkMapBridge({
        url: configuredBridgeUrl, signal, fallbackToLocal: false,
        token: bridgeToken,
      });
      if (signal.aborted) return;
      if (!probe?.ok || probe.url !== configuredBridgeUrl) {
        setM5Status('offline');
        setM5Url('');
        setM5Sessions([]);
        return;
      }
      if (!probe.authenticated) {
        setM5Status('token_required');
        setM5Url(probe.url);
        setM5Sessions([]);
        return;
      }
      const rows = await listTalkMapSessions({ url: probe.url, token: bridgeToken, signal });
      if (signal.aborted) return;
      setM5Url(probe.url);
      setM5Sessions(rows);
      setM5Status('connected');
    } catch (failure) {
      if (signal.aborted) return;
      // A refused or unreadable list is not an empty library: say so, show nothing.
      setM5Sessions([]);
      if (failure?.code === 'unauthorized') {
        setM5Status('token_required');
      } else {
        setM5Status('unlisted');
      }
    }
  }, [configuredBridgeUrl, bridgeToken]);

  // Automatically load the Shared M5 Library when the user has explicitly paired a Bearer token.
  // Visitors without a saved token see an explicit "Connect M5 Library" button instead of background fetches.
  useEffect(() => {
    if (!credentialsReady || !bridgeToken) return;
    void loadM5Library();
  }, [credentialsReady, bridgeToken, loadM5Library]);

  async function removeLocal(record) {
    if (!window.confirm(`Remove “${record.title}” and its audio from this device? This cannot be undone. Cloud copies are not affected.`)) return;
    try {
      await deleteLocalConversation(record.id);
      setRecords(rows => rows.filter(row => row.id !== record.id));
    } catch (failure) {
      setError(failure?.code === 'legacy_cache_busy' ? failure.message : 'Could not remove this recording. Its saved copy may still be present.');
    }
  }

  async function openM5Session(session) {
    if (!m5Url || openingId) return;
    const { signal } = lifetime.current;
    setOpeningId(session.id);
    setError('');
    setM5Notice('');
    try {
      const raw = await fetchTalkMapThreadsArtifact(session.id, { url: m5Url, token: bridgeToken, signal });
      if (signal.aborted) return;
      const threadsBundle = validateThreadsArtifact(raw);
      let audioFile = null;
      if (session.hasAudio) {
        try {
          const fetched = await fetchTalkMapSessionAudioBlob(session.id, {
            url: m5Url, signal,
            token: bridgeToken,
            title: session.title || session.id,
          });
          audioFile = fetched.file;
        } catch {
          // Non-fatal: still open the transcript/map even if audio fetch fails.
        }
      }
      if (signal.aborted) return;
      navigate('/view', {
        state: {
          threadsBundle,
          sourceName: `${session.title || session.id}.threads`,
          ...(audioFile ? { audioFile } : {}),
        },
      });
    } catch (failure) {
      setError(`Could not open M5 session: ${String(failure?.message || failure)}`);
    } finally {
      setOpeningId(null);
    }
  }

  function startRename(session) {
    setRenamingId(session.id);
    setRenameDraft(session.title || '');
    setError('');
  }

  async function commitRename(session) {
    const nextTitle = renameDraft.trim();
    if (!nextTitle || !m5Url || mutatingId) return;
    setMutatingId(session.id);
    setError('');
    try {
      const receipt = await renameTalkMapSession(session.id, { title: nextTitle }, { url: m5Url, token: bridgeToken });
      // Show the title the Mac stored, which it may have tidied.
      setM5Sessions(rows => rows.map(row => (row.id === session.id ? { ...row, title: receipt.title } : row)));
      setRenamingId(null);
      setRenameDraft('');
    } catch (failure) {
      setError(`Could not rename M5 session: ${String(failure?.message || failure)}`);
      // Any failure after sending (no reply, a lost connection, an unconfirmed receipt) leaves the
      // outcome unknown, so show the library as the Mac has it. Only a refused token is certain.
      if (failure?.code !== 'unauthorized') void loadM5Library();
    } finally {
      setMutatingId(null);
    }
  }

  async function trashM5Session(session) {
    if (!m5Url || mutatingId) return;
    const label = session.title || session.id;
    if (!window.confirm(`Move “${label}” to Trash on your M5 Mac?`)) return;
    setMutatingId(session.id);
    setError('');
    try {
      await deleteTalkMapSession(session.id, { url: m5Url, token: bridgeToken });
      setM5Sessions(rows => rows.filter(row => row.id !== session.id));
      setM5Notice(`Moved “${label}” to macOS Trash on M5.`);
    } catch (failure) {
      setError(`Could not remove M5 session: ${String(failure?.message || failure)}`);
      // Any failure after sending (no reply, a lost connection, an unconfirmed receipt) leaves the
      // outcome unknown, so show the library as the Mac has it. Only a refused token is certain.
      if (failure?.code !== 'unauthorized') void loadM5Library();
    } finally {
      setMutatingId(null);
    }
  }

  const isTailscaleBridge = m5Url.startsWith('https://');

  return (
    <section className="mx-auto mb-8 max-w-2xl" aria-label="Recorded on this device">
      <h2 className="text-base font-semibold text-slate-800">Recorded on this device</h2>
      <p className="mt-2 text-xs leading-5 text-slate-500">
        Audio, transcripts and maps saved in this browser. Clearing site data removes these copies; download anything you want to keep elsewhere.
      </p>
      {error && (
        <p role="alert" className="mt-3 text-sm text-rose-800">
          {error}{' '}
          <button type="button" className="min-h-11 underline" onClick={() => setRetry(v => v + 1)}>
            Retry local library
          </button>
        </p>
      )}
      {!records && !error && <p className="mt-4 text-sm">Loading recordings…</p>}
      {records?.length === 0 && (
        <p className="mt-4 text-sm text-slate-500">
          No recordings saved here yet. <Link className="underline" to="/new">Start a conversation</Link>
        </p>
      )}
      <ul className="mt-4 space-y-2">
        {records?.map(record => (
          <li key={record.id} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-3">
            <Link className="flex min-h-11 min-w-0 flex-1 items-center gap-3" to={`/new?local=${encodeURIComponent(record.id)}`}>
              <Mic className="shrink-0 text-slate-400" size={18} aria-hidden="true" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium">{record.title}</span>
                <span className="mt-1 block text-xs text-slate-500">
                  {new Date(record.updatedAt).toLocaleString()} · {record.stage === 'stopped' ? 'Finished' : 'Recovered or paused'}
                </span>
              </span>
            </Link>
            <button
              type="button"
              className="flex min-h-11 min-w-11 items-center justify-center rounded hover:bg-rose-50"
              aria-label={`Remove ${record.title} from this device`}
              onClick={() => void removeLocal(record)}
            >
              <Trash2 size={16} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-7 border-t border-slate-200 pt-5" aria-label="M5 Library via Tailscale">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-800">M5 TalkMap Library</h3>
            {m5Status === 'connected' && (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                <Laptop size={11} aria-hidden="true" />
                {isTailscaleBridge ? 'M5 Library · Tailscale' : 'M5 Library · Local'}
              </span>
            )}
            {m5Status === 'token_required' && (
              <span className="inline-flex items-center rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800">
                Token Required
              </span>
            )}
            {m5Status === 'offline' && (
              <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                M5 Offline / Tailscale Disconnected
              </span>
            )}
          </div>
          <button
            type="button"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            disabled={m5Status === 'loading'}
            onClick={() => void loadM5Library()}
          >
            <RefreshCw size={12} className={m5Status === 'loading' ? 'animate-spin' : undefined} aria-hidden="true" />
            {m5Status === 'loading' ? 'Connecting…' : m5Status === 'connected' ? 'Refresh M5' : 'Connect M5 Library'}
          </button>
        </div>

        {m5Notice && <p role="status" className="mt-2 text-xs text-slate-600">{m5Notice}</p>}
        {m5Status === 'token_required' && (
          <p role="status" className="mt-2 text-xs text-amber-800">
            M5 TalkMap answered over Tailscale, but requires a Bearer token.{' '}
            <Link className="underline underline-offset-2" to="/settings/runtime#m5-bridge">Add token in Settings</Link>
          </p>
        )}
        {m5Status === 'offline' && (
          <p role="status" className="mt-2 text-xs text-slate-500">
            M5 Mac is unreachable. Connect Tailscale or open TalkMap on your M5, then retry.
          </p>
        )}
        {m5Status === 'unlisted' && (
          <p role="status" className="mt-2 text-xs text-amber-800">
            The M5 answered but did not return its library list. It may not be empty. Retry, or check TalkMap on the Mac.
          </p>
        )}
        {m5Status === 'connected' && m5Sessions.length === 0 && (
          <p className="mt-3 text-xs text-slate-500">No conversations in your M5 TalkMap library yet.</p>
        )}
        {m5Sessions.length > 0 && (
          <ul className="mt-3 space-y-2">
            {m5Sessions.map(session => {
              const title = session.title || session.id;
              const isRenaming = renamingId === session.id;
              const busy = openingId === session.id || mutatingId === session.id;
              const meta = [
                formatDate(session.updatedAt || session.startedAt),
                formatDuration(session.durationSeconds),
                Number.isFinite(session.utteranceCount) ? `${session.utteranceCount} turns` : '',
                Number.isFinite(session.threadCount) && session.threadCount > 0 ? `${session.threadCount} threads` : '',
              ].filter(Boolean);
              return (
                <li key={session.id} className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-3">
                  {isRenaming ? (
                    <form
                      className="flex min-w-0 flex-1 items-center gap-2"
                      onSubmit={event => { event.preventDefault(); void commitRename(session); }}
                    >
                      <input
                        aria-label={`New title for ${title}`}
                        className="min-h-10 min-w-0 flex-1 rounded-lg border border-slate-300 px-2.5 text-sm text-slate-900 focus:border-slate-500 focus:outline-none"
                        value={renameDraft}
                        maxLength={160}
                        autoFocus
                        onChange={event => setRenameDraft(event.target.value)}
                      />
                      <button
                        type="submit"
                        aria-label="Save title"
                        disabled={busy || !renameDraft.trim()}
                        className="flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-slate-300 bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40"
                      >
                        <Check size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        aria-label="Cancel rename"
                        onClick={() => { setRenamingId(null); setRenameDraft(''); }}
                        className="flex min-h-10 min-w-10 items-center justify-center rounded-lg border border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                      >
                        <X size={15} aria-hidden="true" />
                      </button>
                    </form>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void openM5Session(session)}
                        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left disabled:opacity-60"
                      >
                        <Laptop className="shrink-0 text-amber-600" size={18} aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-sm font-medium text-slate-900">
                              {openingId === session.id ? `Opening ${title}…` : title}
                            </span>
                            <span className="shrink-0 rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800">
                              M5 Library
                            </span>
                            {session.hasAudio && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                <Volume2 size={10} aria-hidden="true" />
                                Audio
                              </span>
                            )}
                          </span>
                          {meta.length > 0 && (
                            <span className="mt-1 block truncate text-xs text-slate-500">{meta.join(' · ')}</span>
                          )}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Rename ${title}`}
                        onClick={() => startRename(session)}
                        className="flex min-h-11 min-w-11 items-center justify-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40"
                      >
                        <Pencil size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={`Move ${title} to M5 Trash`}
                        onClick={() => void trashM5Session(session)}
                        className="flex min-h-11 min-w-11 items-center justify-center rounded text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40"
                      >
                        <Trash2 size={15} aria-hidden="true" />
                      </button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
