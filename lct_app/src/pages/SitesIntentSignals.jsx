import { useCallback, useEffect, useState } from "react";
import PropTypes from "prop-types";
import PageHeader from "../components/PageHeader";
import { useSitesRuntime } from "../contexts/SitesRuntimeContext";
import { LCT_BACKEND_CREDENTIAL_ID, validPersonalKey } from "../services/cloud/sitesProviderPreferences";
import { LCT_BACKEND_ORIGIN } from "../services/tailnetEndpoint";
import { REVIEW_FILTERS, listIntentSignals, readSiteOwner, reviewIntentSignal } from "../services/intentSignalsReview";

// Test intent: lct_app/tests/intent/intent-signals-review.md (ADR-013 amendment 2026-12-22).
// Owner-only. A visitor who is not the Site owner sees a closed page and nothing is requested from
// the backend. Each signal is an offering to review, never a demand: keep it (ready) or let it go.
const FILTER_LABELS = { open: "Open", ready: "Kept", abandoned: "Let go", all: "All" };
const STATUS_LABELS = { active: "new", accumulating: "returning", ready: "kept", abandoned: "let go", formalized: "formalized" };

function SignalCard({ signal, busy, onReview }) {
  const [note, setNote] = useState("");
  const terminal = signal.status === "formalized";
  return <li className="rounded-lg border border-slate-200 bg-white p-4">
    <blockquote className="border-l-2 border-amber-500 pl-3 text-sm leading-6 text-slate-800">&ldquo;{signal.raw_text}&rdquo;</blockquote>
    <p className="mt-2 text-xs text-slate-500">
      {signal.speaker_id}{signal.conversation_name ? ` · ${signal.conversation_name}` : ""}
      {signal.sighting_count > 1 ? ` · raised ${signal.sighting_count} times` : ""}
      {" · "}<span className="text-slate-600">{STATUS_LABELS[signal.status] || signal.status}</span>
    </p>
    <details className="mt-2 text-xs text-slate-600">
      <summary className="cursor-pointer text-slate-500 hover:text-slate-800">Context</summary>
      <p className="mt-1 whitespace-pre-wrap leading-5">{signal.context_window}</p>
      {signal.human_review_note && <p className="mt-1 italic text-slate-500">Note: {signal.human_review_note}</p>}
    </details>
    {!terminal && <div className="mt-3 flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor={`note-${signal.id}`}>Note (optional)</label>
      <input id={`note-${signal.id}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000}
        placeholder="Note (optional)" className="min-h-9 min-w-0 flex-1 rounded border border-slate-200 px-2 text-xs" />
      <button type="button" disabled={busy || signal.status === "ready"} onClick={() => onReview(signal, "ready", note)}
        className="min-h-9 rounded bg-amber-50 px-3 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50">Keep</button>
      <button type="button" disabled={busy || signal.status === "abandoned"} onClick={() => onReview(signal, "abandoned", note)}
        className="min-h-9 rounded px-3 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50">Let go</button>
    </div>}
  </li>;
}

SignalCard.propTypes = {
  signal: PropTypes.shape({ id: PropTypes.string.isRequired, raw_text: PropTypes.string.isRequired, context_window: PropTypes.string,
    speaker_id: PropTypes.string, conversation_name: PropTypes.string, sighting_count: PropTypes.number,
    status: PropTypes.string.isRequired, human_review_note: PropTypes.string }).isRequired,
  busy: PropTypes.bool, onReview: PropTypes.func.isRequired,
};

export default function SitesIntentSignals() {
  const runtime = useSitesRuntime();
  const token = runtime?.keys?.[LCT_BACKEND_CREDENTIAL_ID] || "";
  const [owner, setOwner] = useState(null);
  const [filter, setFilter] = useState("open");
  const [signals, setSignals] = useState(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState("");
  const [draft, setDraft] = useState("");

  useEffect(() => {
    let live = true;
    readSiteOwner().then((value) => { if (live) setOwner(value); });
    return () => { live = false; };
  }, []);

  const load = useCallback(async () => {
    setError("");
    try { setSignals(await listIntentSignals({ token, filter })); }
    catch (cause) { setSignals(null); setError(cause.message); }
  }, [token, filter]);

  useEffect(() => { if (owner && token) void load(); }, [owner, token, load]);

  const review = async (signal, status, note) => {
    setBusyId(signal.id); setError("");
    try {
      const updated = await reviewIntentSignal({ token, id: signal.id, status, note });
      setSignals((rows) => rows?.map((row) => (row.id === updated.id ? { ...row, ...updated } : row)));
    } catch (cause) { setError(cause.message); }
    finally { setBusyId(""); }
  };

  const saveToken = async (event) => {
    event.preventDefault();
    const value = draft.trim();
    if (!validPersonalKey(value)) { setError("Paste the backend token without spaces."); return; }
    try { await runtime.setKey(LCT_BACKEND_CREDENTIAL_ID, value); setDraft(""); }
    catch { setError("The token could not be saved in this browser."); }
  };

  let body;
  if (owner === null) body = <p className="text-sm text-slate-500">Checking access…</p>;
  else if (!owner) body = <p role="status" className="text-sm text-slate-600">This page is only for the Site owner. Sign in with the owner account to review intent signals.</p>;
  else if (!LCT_BACKEND_ORIGIN) body = <p role="status" className="text-sm text-slate-600">This Site build has no owner backend address.</p>;
  else if (!token) body = <form onSubmit={saveToken} className="max-w-md space-y-2">
    <label htmlFor="lct-backend-token" className="block text-sm text-slate-700">Backend token for {new URL(LCT_BACKEND_ORIGIN).hostname}</label>
    <input id="lct-backend-token" type="password" autoComplete="off" value={draft} onChange={(e) => setDraft(e.target.value)}
      className="min-h-10 w-full rounded border border-slate-200 px-2 text-sm" />
    <p className="text-xs text-slate-500">Saved encrypted in this browser and sent only to that address, over the tailnet.</p>
    <button type="submit" className="min-h-10 rounded bg-slate-900 px-4 text-sm text-white hover:bg-slate-700">Save token</button>
  </form>;
  else body = <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div role="group" aria-label="Show" className="inline-flex rounded-full bg-stone-200/70 p-0.5">
        {Object.keys(REVIEW_FILTERS).map((key) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
          className="min-h-9 rounded-full px-3 text-xs text-slate-600 aria-pressed:bg-white aria-pressed:font-medium aria-pressed:text-slate-900">{FILTER_LABELS[key]}</button>)}
      </div>
      <button type="button" onClick={() => runtime.setKey(LCT_BACKEND_CREDENTIAL_ID, "")} className="text-xs text-slate-500 underline-offset-4 hover:underline">Forget token</button>
    </div>
    {signals && (signals.length
      ? <ul className="mt-4 space-y-3">{signals.map((signal) => <SignalCard key={signal.id} signal={signal} busy={busyId === signal.id} onReview={review} />)}</ul>
      : <p className="mt-4 text-sm text-slate-500">No intent signals here.</p>)}
  </>;

  return <main className="min-h-screen bg-[linear-gradient(180deg,#fdfdfb_0%,#f4f2ee_100%)] px-4 pb-24 pt-8 font-sans text-slate-800 sm:px-8">
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="Intent signals" description="Half-formed intentions noticed in your conversations. Keep the ones worth returning to; let the rest go." />
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {body}
    </div>
  </main>;
}
