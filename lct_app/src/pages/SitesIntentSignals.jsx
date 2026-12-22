import { useCallback, useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import PageHeader from "../components/PageHeader";
import { LCT_BACKEND_ORIGIN } from "../services/tailnetEndpoint";
import { REVIEW_FILTERS, listIntentSignals, readSiteOwner, reviewIntentSignal } from "../services/intentSignalsReview";

// Test intent: lct_app/tests/intent/intent-signals-review.md (ADR-013 amendment 2026-12-22).
// Owner-only. A visitor who is not the Site owner sees a closed page and nothing is requested from
// the backend. Ownership is re-checked when the tab regains focus and before every request; a
// lost check clears the token and every loaded signal. The backend token lives only in this page's
// memory: it is never stored, so another account in the same browser cannot inherit it.
// Each signal is an offering to review, never a demand: keep it (ready) or let it go.
const FILTER_LABELS = { open: "Open", ready: "Ready", abandoned: "Let go", all: "All" };

function statusLabel(signal) {
  if (signal.status === "ready") return signal.human_reviewed ? "kept" : "ready, not yet reviewed";
  return { active: "new", accumulating: "returning", abandoned: "let go", formalized: "formalized" }[signal.status] || signal.status;
}

function SignalCard({ signal, busy, onReview }) {
  const [note, setNote] = useState("");
  const kept = signal.status === "ready" && signal.human_reviewed;
  return <li className="rounded-lg border border-slate-200 bg-white p-4">
    <blockquote className="border-l-2 border-amber-500 pl-3 text-sm leading-6 text-slate-800">&ldquo;{signal.raw_text}&rdquo;</blockquote>
    <p className="mt-2 text-xs text-slate-500">
      {signal.speaker_id}{signal.conversation_name ? ` · ${signal.conversation_name}` : ""}
      {signal.sightings.length > 1 ? ` · raised in ${signal.sightings.length} conversations` : ""}
      {" · "}<span className="text-slate-600">{statusLabel(signal)}</span>
    </p>
    <details className="mt-2 text-xs text-slate-600">
      <summary className="cursor-pointer text-slate-500 hover:text-slate-800">Context</summary>
      <p className="mt-1 whitespace-pre-wrap leading-5">{signal.context_window}</p>
      {signal.human_review_note && <p className="mt-1 italic text-slate-500">Note: {signal.human_review_note}</p>}
    </details>
    {signal.status !== "formalized" && <div className="mt-3 flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor={`note-${signal.id}`}>Note (optional)</label>
      <input id={`note-${signal.id}`} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000}
        placeholder="Note (optional)" className="min-h-9 min-w-0 flex-1 rounded border border-slate-200 px-2 text-xs" />
      <button type="button" disabled={busy || (kept && !note.trim())} onClick={() => onReview(signal, "ready", note)}
        className="min-h-9 rounded bg-amber-50 px-3 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50">Keep</button>
      <button type="button" disabled={busy || (signal.status === "abandoned" && !note.trim())} onClick={() => onReview(signal, "abandoned", note)}
        className="min-h-9 rounded px-3 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50">Let go</button>
    </div>}
  </li>;
}

SignalCard.propTypes = {
  signal: PropTypes.shape({ id: PropTypes.string.isRequired, raw_text: PropTypes.string.isRequired, context_window: PropTypes.string,
    speaker_id: PropTypes.string, conversation_name: PropTypes.string, sightings: PropTypes.array.isRequired,
    status: PropTypes.string.isRequired, human_reviewed: PropTypes.bool, human_review_note: PropTypes.string }).isRequired,
  busy: PropTypes.bool, onReview: PropTypes.func.isRequired,
};

export default function SitesIntentSignals() {
  const [access, setAccess] = useState("checking"); // checking | owner | not-owner | unknown
  const [token, setToken] = useState("");
  const [draft, setDraft] = useState("");
  const [filter, setFilter] = useState("open");
  const [signals, setSignals] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(() => new Set());
  const generation = useRef(0);
  const inflight = useRef(null);

  // Everything private goes at once: token, rows, pending loads.
  const closeAll = useCallback((next) => {
    generation.current += 1;
    inflight.current?.abort();
    setToken(""); setSignals(null); setBusy(new Set()); setAccess(next);
  }, []);

  const confirmOwner = useCallback(async () => {
    const result = await readSiteOwner();
    if (result !== "owner") { closeAll(result); return false; }
    setAccess("owner");
    return true;
  }, [closeAll]);

  useEffect(() => {
    void confirmOwner();
    const recheck = () => { if (document.visibilityState === "visible") void confirmOwner(); };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => { window.removeEventListener("focus", recheck); document.removeEventListener("visibilitychange", recheck); };
  }, [confirmOwner]);

  const load = useCallback(async () => {
    const mine = ++generation.current;
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    setError(""); setSignals(null);
    if (!(await confirmOwner()) || mine !== generation.current) return;
    try {
      const rows = await listIntentSignals({ token, filter, signal: controller.signal });
      if (mine === generation.current) setSignals(rows);
    } catch (cause) {
      if (mine !== generation.current || cause.code === "aborted") return;
      setError(cause.message);
      if (cause.code === "token") setToken("");
    }
  }, [token, filter, confirmOwner]);

  useEffect(() => { if (access === "owner" && token) void load(); }, [access, token, load]);

  const review = async (signal, status, note) => {
    setBusy((ids) => new Set(ids).add(signal.id)); setError("");
    const mine = generation.current;
    try {
      if (!(await confirmOwner())) return;
      const updated = await reviewIntentSignal({ token, id: signal.id, status, note });
      if (mine === generation.current) setSignals((rows) => rows?.map((row) => (row.id === updated.id ? updated : row)));
    } catch (cause) { if (mine === generation.current) setError(cause.message); }
    finally { setBusy((ids) => { const next = new Set(ids); next.delete(signal.id); return next; }); }
  };

  const submitToken = (event) => {
    event.preventDefault();
    const value = draft.trim();
    if (!/^[!-~]{1,512}$/.test(value)) { setError("Paste the backend token without spaces."); return; }
    setDraft(""); setError(""); setToken(value);
  };

  let body;
  if (access === "checking") body = <p className="text-sm text-slate-500">Checking access…</p>;
  else if (access === "unknown") body = <div role="status" className="space-y-2 text-sm text-slate-600">
    <p>Access could not be checked right now.</p>
    <button type="button" onClick={() => { setAccess("checking"); void confirmOwner(); }} className="text-sm underline underline-offset-4">Try again</button>
  </div>;
  else if (access === "not-owner") body = <p role="status" className="text-sm text-slate-600">This page is only for the Site owner. Sign in with the owner account to review intent signals.</p>;
  else if (!LCT_BACKEND_ORIGIN) body = <p role="status" className="text-sm text-slate-600">This Site build has no owner backend address.</p>;
  else if (!token) body = <form onSubmit={submitToken} className="max-w-md space-y-2">
    <label htmlFor="lct-backend-token" className="block text-sm text-slate-700">Backend token for {new URL(LCT_BACKEND_ORIGIN).hostname}</label>
    <input id="lct-backend-token" type="password" autoComplete="off" value={draft} onChange={(e) => setDraft(e.target.value)}
      className="min-h-10 w-full rounded border border-slate-200 px-2 text-sm" />
    <p className="text-xs text-slate-500">Kept only while this page is open, and sent only to that address, over the tailnet.</p>
    <button type="submit" className="min-h-10 rounded bg-slate-900 px-4 text-sm text-white hover:bg-slate-700">Open signals</button>
  </form>;
  else body = <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div role="group" aria-label="Show" className="inline-flex rounded-full bg-stone-200/70 p-0.5">
        {Object.keys(REVIEW_FILTERS).map((key) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)}
          className="min-h-9 rounded-full px-3 text-xs text-slate-600 aria-pressed:bg-white aria-pressed:font-medium aria-pressed:text-slate-900">{FILTER_LABELS[key]}</button>)}
      </div>
      <button type="button" onClick={() => closeAll("owner")} className="text-xs text-slate-500 underline-offset-4 hover:underline">Close and forget token</button>
    </div>
    {signals === null && !error && <p className="mt-4 text-sm text-slate-500">Loading…</p>}
    {signals && (signals.length
      ? <ul className="mt-4 space-y-3">{signals.map((signal) => <SignalCard key={signal.id} signal={signal} busy={busy.has(signal.id)} onReview={review} />)}</ul>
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
