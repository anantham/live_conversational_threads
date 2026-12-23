import { useCallback, useEffect, useRef, useState } from "react";
import PropTypes from "prop-types";
import PageHeader from "../components/PageHeader";
import { LCT_BACKEND_ORIGIN } from "../services/tailnetEndpoint";
import { REVIEW_FILTERS, listIntentSignals, readSiteOwner, reviewIntentSignal } from "../services/intentSignalsReview";

// Test intent: lct_app/tests/intent/intent-signals-review.md (ADR-013 amendment 2026-12-22).
// Owner-only. A visitor who is not the Site owner sees a closed page and nothing is requested from
// the backend. The backend token lives only in this page's memory; it is never stored.
//
// One rule governs every asynchronous step: an *epoch*. Hiding the tab, leaving the page, forgetting
// the token or losing ownership ends the epoch, aborts every request of it (owner checks included)
// and drops the loaded signals; nothing from an ended epoch may change state or send a request.
// A new epoch starts with one owner check, shared by everything that needs it, and private content
// is rendered only while the current epoch's check said "owner" and the tab is visible. Leaving the
// page (pagehide) also drops the token and unsent notes. Each signal is an offering, never a demand.
const FILTER_LABELS = { open: "Open", ready: "Ready", abandoned: "Let go", all: "All" };
// Private content opens only in a visible window that has focus.
const canOpen = () => document.visibilityState === "visible" && document.hasFocus();
const inFilter = (filter, status) => REVIEW_FILTERS[filter] === "all" || REVIEW_FILTERS[filter].split(",").includes(status);

function statusLabel(signal) {
  if (signal.status === "ready") return signal.human_reviewed ? "kept" : "ready, not yet reviewed";
  return { active: "new", accumulating: "returning", abandoned: "let go", formalized: "formalized" }[signal.status] || signal.status;
}

function SignalCard({ signal, busy, unsure, note, onNote, onReview }) {
  const kept = signal.status === "ready" && signal.human_reviewed;
  return <li className="rounded-lg border border-slate-200 bg-white p-4">
    <blockquote className="border-l-2 border-amber-500 pl-3 text-sm leading-6 text-slate-800">&ldquo;{signal.raw_text}&rdquo;</blockquote>
    <p className="mt-2 text-xs text-slate-500">
      {signal.speaker_id}{signal.conversation_name ? ` · ${signal.conversation_name}` : ""}
      {signal.sightings.length > 1 ? ` · raised in ${signal.sightings.length} conversations` : ""}
      {" · "}<span className="text-slate-600">{unsure ? "checking what was saved…" : statusLabel(signal)}</span>
    </p>
    <details className="mt-2 text-xs text-slate-600">
      <summary className="cursor-pointer text-slate-500 hover:text-slate-800">Context</summary>
      <p className="mt-1 whitespace-pre-wrap leading-5">{signal.context_window}</p>
      {signal.human_review_note && <p className="mt-1 italic text-slate-500">Note: {signal.human_review_note}</p>}
    </details>
    {signal.status !== "formalized" && <div className="mt-3 flex flex-wrap items-center gap-2">
      <label className="sr-only" htmlFor={`note-${signal.id}`}>Note (optional)</label>
      <input id={`note-${signal.id}`} value={note} disabled={busy} onChange={(e) => onNote(signal.id, e.target.value)} maxLength={2000}
        placeholder="Note (optional)" className="min-h-9 min-w-0 flex-1 rounded border border-slate-200 px-2 text-xs" />
      <button type="button" disabled={busy || (kept && !note.trim())} onClick={() => onReview(signal, "ready")}
        className="min-h-9 rounded bg-amber-50 px-3 text-xs font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50">Keep</button>
      <button type="button" disabled={busy || (signal.status === "abandoned" && !note.trim())} onClick={() => onReview(signal, "abandoned")}
        className="min-h-9 rounded px-3 text-xs text-slate-600 hover:bg-slate-100 disabled:opacity-50">Let go</button>
    </div>}
  </li>;
}

SignalCard.propTypes = {
  signal: PropTypes.shape({ id: PropTypes.string.isRequired, raw_text: PropTypes.string.isRequired, context_window: PropTypes.string,
    speaker_id: PropTypes.string, conversation_name: PropTypes.string, sightings: PropTypes.array.isRequired,
    status: PropTypes.string.isRequired, human_reviewed: PropTypes.bool, human_review_note: PropTypes.string }).isRequired,
  busy: PropTypes.bool, unsure: PropTypes.bool, note: PropTypes.string.isRequired, onNote: PropTypes.func.isRequired, onReview: PropTypes.func.isRequired,
};

export default function SitesIntentSignals() {
  const [access, setAccess] = useState("checking"); // checking | owner | not-owner | unknown
  const [token, setToken] = useState("");
  const [draft, setDraft] = useState("");
  const [filter, setFilter] = useState("open");
  const [signals, setSignals] = useState(null);
  const [error, setError] = useState(""); // the token form's or a check's message
  const [failures, setFailures] = useState(() => new Map()); // signal id -> why its review failed
  const [unsure, setUnsure] = useState(() => new Set()); // reviews of unknown outcome, until the next read
  const [listError, setListError] = useState(""); // why the current list could not be read
  const [notice, setNotice] = useState(""); // a review interrupted by a pause, shown after re-checking
  const [notes, setNotes] = useState(() => new Map());
  const [busy, setBusy] = useState(() => new Set());
  const [refresh, setRefresh] = useState(0);
  const epoch = useRef({ id: 0, controller: new AbortController(), check: null });
  const listGeneration = useRef(0); // bumped when a review result is applied: older reads are stale
  const pending = useRef(new Map()); // signal id -> "unsent" | "sent", for reviews of the current epoch
  const filterRef = useRef(filter);
  filterRef.current = filter;

  /**
   * Ends the current epoch: every request of it is aborted and its results are ignored. Reviews
   * it stops are reported here, at once, so no later continuation needs to touch state.
   */
  const endEpoch = useCallback((next = "checking", { report = true } = {}) => {
    const stopped = [...pending.current.values()];
    pending.current = new Map();
    const unsent = stopped.filter((phase) => phase === "unsent").length;
    const unconfirmed = stopped.length - unsent;
    if (!report) setNotice("");
    else if (stopped.length) setNotice([
      unsent && `${unsent} review${unsent > 1 ? "s were" : " was"} paused before sending and not saved; choose Keep or Let go again.`,
      unconfirmed && `${unconfirmed} review${unconfirmed > 1 ? "s were" : " was"} sent but not confirmed; check ${unconfirmed > 1 ? "those signals" : "that signal"} before trying again.`,
    ].filter(Boolean).join(" "));
    epoch.current.controller.abort();
    epoch.current = { id: epoch.current.id + 1, controller: new AbortController(), check: null, settled: false };
    setSignals(null); setBusy(new Set()); setAccess(next);
  }, []);

  /**
   * The current epoch's owner check, shared by every caller while it is pending. `fresh` (used
   * before a review) starts a new check once the previous one has settled. Resolves null when the
   * epoch ended meanwhile (hiding the tab always ends it); only the newest check may change access.
   */
  const authorize = useCallback((fresh = false) => {
    const current = epoch.current;
    if (!current.check || (fresh && current.settled)) {
      current.settled = false;
      const check = readSiteOwner(fetch, current.controller.signal).then((result) => {
        if (epoch.current !== current || current.check !== check) return null;
        current.settled = true;
        if (result === "owner") {
          if (!canOpen()) { endEpoch(); return null; } // no focus: closed until focus returns
          setAccess("owner"); return result;
        }
        // Anything but "owner" ends the epoch. A confirmed "not owner" also drops the token and
        // unsent notes; an "unknown" keeps them unrendered for a successful retry.
        if (result === "not-owner") { setToken(""); setDraft(""); setNotes(new Map()); setError(""); setFailures(new Map()); setUnsure(new Set()); }
        endEpoch(result, { report: result !== "not-owner" });
        return result;
      });
      current.check = check;
    }
    return current.check;
  }, [endEpoch]);

  const startEpoch = useCallback(() => { endEpoch(); void authorize(); }, [endEpoch, authorize]);

  // A rejected token is dropped for this epoch and anything still using it is cancelled; the owner
  // check is unaffected, so the token form appears only for a verified owner.
  const rejectToken = useCallback((from, message) => {
    if (from !== epoch.current) return; // a refusal from an ended epoch changes nothing
    setToken(""); setError(message); setFailures(new Map()); setUnsure(new Set());
    startEpoch();
  }, [startEpoch]);

  useEffect(() => {
    void authorize();
    const onVisibility = () => { if (canOpen()) startEpoch(); else endEpoch(); };
    const onLeave = () => { endEpoch("checking", { report: false }); setToken(""); setDraft(""); setNotes(new Map()); setError(""); setFailures(new Map()); setUnsure(new Set()); };
    const onReturn = (event) => { if (event.persisted && canOpen()) startEpoch(); };
    // Returning to a visible window (another window may have changed the Site account) re-checks.
    // Losing focus hides private content too (an account can change in another visible window).
    const onFocus = () => { if (canOpen()) startEpoch(); };
    const onBlur = () => endEpoch();
    window.addEventListener("focus", onFocus);
    window.addEventListener("blur", onBlur);
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onLeave);
    window.addEventListener("pageshow", onReturn);
    const epochRef = epoch;
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onLeave);
      window.removeEventListener("pageshow", onReturn);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("blur", onBlur);
      epochRef.current.controller.abort();
      epochRef.current = { id: epochRef.current.id + 1, controller: new AbortController(), check: null };
    };
  }, [authorize, endEpoch, startEpoch]);

  // The list follows the current epoch, token, filter and refresh request.
  useEffect(() => {
    if (access !== "owner" || !token) return undefined;
    const current = epoch.current;
    const generation = listGeneration.current;
    const local = new AbortController();
    const abort = () => local.abort();
    current.controller.signal.addEventListener("abort", abort, { once: true });
    (async () => {
      // Every read is preceded by a fresh owner check (shared while one is pending).
      if ((await authorize(true)) !== "owner" || epoch.current !== current || local.signal.aborted) return;
      try {
        const rows = await listIntentSignals({ token, filter, signal: local.signal });
        if (epoch.current === current && !local.signal.aborted && generation === listGeneration.current) { setSignals(rows); setListError(""); setUnsure(new Set()); }
      } catch (cause) {
        if (epoch.current !== current) return;
        if (cause.code === "token") rejectToken(current, cause.message);
        else if (!local.signal.aborted && generation === listGeneration.current) setListError(cause.message);
      }
    })();
    return () => { local.abort(); current.controller.signal.removeEventListener("abort", abort); };
  }, [access, token, filter, refresh, authorize, rejectToken]);

  // A new filter or token shows nothing until its own list arrives; a refresh keeps the rows.
  useEffect(() => { setSignals(null); setListError(""); }, [filter, token]);

  const review = async (signal, status) => {
    const current = epoch.current;
    const note = notes.get(signal.id) || "";
    setBusy((ids) => new Set(ids).add(signal.id)); setNotice("");
    setFailures((all) => { if (!all.has(signal.id)) return all; const next = new Map(all); next.delete(signal.id); return next; });
    pending.current.set(signal.id, "unsent");
    try {
      if ((await authorize(true)) !== "owner" || epoch.current !== current) return;
      pending.current.set(signal.id, "sent");
      const updated = await reviewIntentSignal({ token, id: signal.id, status, note, signal: current.controller.signal });
      if (epoch.current !== current) return;
      // Applied at once from the validated reply against the filter shown now, then re-read; any
      // read started before this point is stale and will be ignored.
      listGeneration.current += 1;
      // Rows are matched by the id that was submitted (the reply's id was checked against it).
      setSignals((rows) => rows && (inFilter(filterRef.current, updated.status)
        ? rows.map((row) => (row.id === signal.id ? updated : row)) : rows.filter((row) => row.id !== signal.id)));
      setNotes((all) => { if ((all.get(signal.id) || "") !== note) return all; const next = new Map(all); next.delete(signal.id); return next; });
      setRefresh((n) => n + 1);
    } catch (cause) {
      // A stopped epoch already reported this review; its continuation changes nothing.
      if (epoch.current !== current || cause.code === "aborted") return;
      if (cause.code === "token") { pending.current.delete(signal.id); rejectToken(current, cause.message); return; }
      // Each failure is kept per signal, so concurrent failures never hide one another. When the
      // request may have reached the backend (no reply, an unreadable reply, a server error) the
      // outcome is unknown: say so, keep the note, re-read, and never retry automatically.
      const unconfirmed = ["unreachable", "malformed", "failed"].includes(cause.code);
      const quote = signal.raw_text.length > 60 ? `${signal.raw_text.slice(0, 57)}…` : signal.raw_text;
      setFailures((all) => new Map(all).set(signal.id, unconfirmed
        ? `Saving “${quote}” could not be confirmed (${cause.message}) Check it before trying again.`
        : `“${quote}”: ${cause.message}`));
      // Until the next read arrives the card is locked and says its state is being checked.
      if (unconfirmed) { listGeneration.current += 1; setUnsure((ids) => new Set(ids).add(signal.id)); setRefresh((n) => n + 1); }
      // A vanished or formalized signal leaves the list at once; the list is then re-read.
      if (cause.code === "missing" || cause.code === "formalized") {
        listGeneration.current += 1;
        setSignals((rows) => rows && rows.filter((row) => row.id !== signal.id));
        setRefresh((n) => n + 1);
      }
    } finally {
      if (epoch.current === current) {
        pending.current.delete(signal.id);
        setBusy((ids) => { const next = new Set(ids); next.delete(signal.id); return next; });
      }
    }
  };

  const submitToken = (event) => {
    event.preventDefault();
    const value = draft.trim();
    if (!/^[!-~]{1,512}$/.test(value)) { setError("Paste the backend token without spaces."); return; }
    setDraft(""); setError(""); setToken(value);
  };

  const forget = () => { setToken(""); setDraft(""); setNotes(new Map()); setError(""); setFailures(new Map()); setUnsure(new Set()); endEpoch("checking", { report: false }); void authorize(); };
  const setNote = (id, value) => setNotes((all) => new Map(all).set(id, value));

  let body;
  if (access === "checking") body = <p className="text-sm text-slate-500">Checking access…</p>;
  else if (access === "unknown") body = <div role="status" className="space-y-2 text-sm text-slate-600">
    <p>Access could not be checked right now.</p>
    <button type="button" onClick={startEpoch} className="text-sm underline underline-offset-4">Try again</button>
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
        {Object.keys(REVIEW_FILTERS).map((key) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => { setError(""); if (key === filter) setRefresh((n) => n + 1); else setFilter(key); }}
          className="min-h-9 rounded-full px-3 text-xs text-slate-600 aria-pressed:bg-white aria-pressed:font-medium aria-pressed:text-slate-900">{FILTER_LABELS[key]}</button>)}
      </div>
      <button type="button" onClick={forget} className="text-xs text-slate-500 underline-offset-4 hover:underline">Close and forget token</button>
    </div>
    {notice && <p role="status" className="mt-4 text-sm text-amber-800">{notice}</p>}
    {listError && <div role="alert" className="mt-4 space-y-1 text-sm text-red-700"><p>{listError}</p>
      <button type="button" onClick={() => { setListError(""); setRefresh((n) => n + 1); }} className="text-sm text-slate-700 underline underline-offset-4">Try again</button></div>}
    {signals === null && !listError && <p className="mt-4 text-sm text-slate-500">Loading…</p>}
    {signals && (signals.length
      ? <ul className="mt-4 space-y-3">{signals.map((signal) => <SignalCard key={signal.id} signal={signal} busy={busy.has(signal.id) || unsure.has(signal.id)} unsure={unsure.has(signal.id)}
        note={notes.get(signal.id) || ""} onNote={setNote} onReview={review} />)}</ul>
      : <p className="mt-4 text-sm text-slate-500">No intent signals here.</p>)}
  </>;

  return <main className="min-h-screen bg-[linear-gradient(180deg,#fdfdfb_0%,#f4f2ee_100%)] px-4 pb-24 pt-8 font-sans text-slate-800 sm:px-8">
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader title="Intent signals" description="Half-formed intentions noticed in your conversations. Keep the ones worth returning to; let the rest go." />
      {access === "owner" && error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {access === "owner" && failures.size > 0 && <ul role="alert" className="space-y-1 text-sm text-red-700">
        {[...failures].map(([id, message]) => <li key={id}>{message}</li>)}</ul>}
      {body}
    </div>
  </main>;
}
