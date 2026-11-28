import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation } from "react-router-dom";
import { MessageCircle, UserRound, LogOut, X } from "lucide-react";
import SitesGoogleSignIn from "./SitesGoogleSignIn";
import { checkSiteSession } from "../services/cloud/siteSession.js";
import { recordAuthUiTiming, requestWithin } from "./sitesAuthUi";

const SESSION_TIMEOUT_MS = 10_000;
const TIMING_KEY = "lct.sites_session_check_timing.v1";
const TIMING_OUTCOMES = new Set(["guest", "signed-in", "error", "timeout", "cancelled"]);

// Keep only small, payload-free samples; storage may be unavailable in private browsing.
function recordTiming(durationMs, outcome, retryCount) {
  try {
    const storage = window.localStorage;
    const saved = JSON.parse(storage.getItem(TIMING_KEY) || "[]");
    const previous = Array.isArray(saved) ? saved.filter((sample) =>
      Number.isFinite(sample?.durationMs) &&
      TIMING_OUTCOMES.has(sample?.outcome) &&
      Number.isInteger(sample?.retryCount) && sample.retryCount >= 0,
    ).map((sample) => ({
      durationMs: sample.durationMs,
      outcome: sample.outcome,
      retryCount: sample.retryCount,
    })) : [];
    storage.setItem(TIMING_KEY, JSON.stringify([
      ...previous,
      { durationMs: Math.max(0, Math.round(durationMs)), outcome, retryCount },
    ].slice(-8)));
  } catch {
    // Timing history is optional and must never interrupt public browsing.
  }
}

export default function SitesAccessPanel() {
  const { pathname, search, hash } = useLocation();
  const inPrivateFiles = pathname === "/private-files" || pathname === "/private-files/";
  const inRecording = ["/new", "/new/", "/import-audio", "/import-audio/", "/import-youtube", "/import-youtube/"].includes(pathname) || pathname.startsWith("/meeting/");
  const inMeetingEntry = pathname === "/meeting" || pathname === "/meeting/";
  // Offer, never direct: the panel waits to be asked (the chip, a #site-access link, or a
  // feature that needs an account). Private files show it inline, since they need an account.
  const [expanded, setExpanded] = useState(() => inPrivateFiles || hash === "#site-access");
  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const panelRef = useRef(null);
  const focusOnOpen = useRef(false);
  const focusOnDismiss = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState("checking");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");
  const [signOutElapsed, setSignOutElapsed] = useState(0);
  const signOutRef = useRef(null);
  const signOutRetries = useRef(0);
  const mountedRef = useRef(true);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  const openPanel = useCallback(() => {
    if (expandedRef.current) {
      panelRef.current?.focus();
      return;
    }
    focusOnOpen.current = true;
    setExpanded(true);
  }, []);

  useEffect(() => {
    if (expanded && focusOnOpen.current) {
      panelRef.current?.focus();
      focusOnOpen.current = false;
    } else if (!expanded && focusOnDismiss.current) {
      (inRecording ? document.querySelector('button[aria-controls="conversation-more"]') : panelRef.current?.querySelector("button"))?.focus();
      focusOnDismiss.current = false;
    }
  }, [expanded, inRecording]);

  function dismissPanel() {
    focusOnDismiss.current = true;
    setExpanded(false);
  }

  // Escape does what the close button does, but only for a key pressed inside the panel.
  // It listens on window in the capture phase, the first stop of every keydown, so the
  // node-detail drawer (document, capture) and the map's "go back a level" (window,
  // bubble) never see an Escape meant for this panel.
  useEffect(() => {
    if (!expanded) return undefined;
    const closeOnEscape = (event) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
      if (!panelRef.current?.contains(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
      focusOnDismiss.current = true;
      setExpanded(false);
    };
    window.addEventListener("keydown", closeOnEscape, { capture: true });
    return () => window.removeEventListener("keydown", closeOnEscape, { capture: true });
  }, [expanded]);

  useEffect(() => {
    if (hash === "#site-access") openPanel();
    else if (inRecording || inMeetingEntry) {
      if (panelRef.current?.contains(document.activeElement)) focusOnDismiss.current = true;
      setExpanded(false);
    }
  }, [hash, inRecording, inMeetingEntry, openPanel]);

  useEffect(() => {
    // Repeated clicks on an unchanged hash do not fire hashchange.
    const onAccessLink = (event) => {
      const link = event.target.closest?.('a[href="#site-access"], button[aria-controls="site-access"]');
      if (link) openPanel();
    };
    document.addEventListener("click", onAccessLink);
    return () => document.removeEventListener("click", onAccessLink);
  }, [openPanel]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (signOutRef.current) {
        const pending = signOutRef.current;
        pending.controller.abort();
        recordAuthUiTiming("signout", Date.now() - pending.started, "cancelled", pending.retries);
        signOutRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!signingOut) return undefined;
    const timer = window.setInterval(() => {
      if (signOutRef.current) setSignOutElapsed(Math.floor((Date.now() - signOutRef.current.started) / 1000));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [signingOut]);

  function finishSignOut(pending, outcome) {
    if (signOutRef.current !== pending) return false;
    recordAuthUiTiming("signout", Date.now() - pending.started, outcome, pending.retries);
    signOutRef.current = null;
    if (mountedRef.current) setSigningOut(false);
    return true;
  }

  function cancelSignOut() {
    const pending = signOutRef.current;
    if (!pending) return;
    pending.controller.abort();
    finishSignOut(pending, "cancelled");
    setSignOutError("");
  }

  async function signOut() {
    if (signOutRef.current) return;
    const pending = { controller: new AbortController(), started: Date.now(), retries: ++signOutRetries.current };
    signOutRef.current = pending;
    setSigningOut(true);
    setSignOutElapsed(0);
    setSignOutError("");
    try {
      await requestWithin("/api/auth/logout", {
        method: "POST", credentials: "same-origin", cache: "no-store",
        headers: { "Content-Type": "application/json", "x-lct-auth-write": "1" },
        body: "{}", signal: pending.controller.signal,
      });
      if (!mountedRef.current || !finishSignOut(pending, "complete")) return;
      const safePath = pathname.startsWith("/") && !pathname.startsWith("//") ? pathname + search : "/";
      const link = document.createElement("a");
      link.href = `/signout-with-chatgpt?return_to=${encodeURIComponent(safePath)}`;
      link.target = "_top";
      link.click();
    } catch (cause) {
      if (mountedRef.current && signOutRef.current === pending) {
        finishSignOut(pending, cause.message.includes("timed out") ? "timeout" : "error");
        setSignOutError(cause.name === "AbortError" ? "" : "Sign-out could not finish. Please try again.");
      }
    }
  }

  useEffect(() => {
    let active = true;
    let finished = false;
    const controller = new AbortController();
    const startedAt = Date.now();
    setStatus("checking");
    setElapsedSeconds(0);

    const elapsedTimer = window.setInterval(() => {
      if (active) setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    const finish = (result) => {
      if (finished) return;
      finished = true;
      window.clearInterval(elapsedTimer);
      window.clearTimeout(timeoutTimer);
      recordTiming(Date.now() - startedAt, result, attempt);
      if (active) setStatus(result === "timeout" ? "error" : result);
    };
    const timeoutTimer = window.setTimeout(() => {
      controller.abort();
      finish("timeout");
    }, SESSION_TIMEOUT_MS);

    async function checkSession() {
      try {
        const result = await checkSiteSession(controller.signal);
        if (active) finish(result);
      } catch {
        if (active) finish("error");
      }
    }

    void checkSession();
    return () => {
      active = false;
      controller.abort();
      finish("cancelled");
    };
  }, [attempt]);

  return (
    <aside hidden={inRecording && !expanded} ref={panelRef} id="site-access" tabIndex={-1} className={`${inPrivateFiles ? "mx-auto my-4" : inRecording ? `fixed ${expanded ? "top-14" : "top-3"} right-3 z-50` : "fixed bottom-4 right-4 z-50"} ${expanded && !inPrivateFiles ? "max-h-[45dvh] overflow-y-auto" : ""} ${expanded ? "w-[min(22rem,calc(100vw-2rem))] px-4 py-3" : "w-fit p-1"} rounded-xl bg-white text-sm text-slate-700 shadow-[0_8px_28px_rgba(15,23,42,0.16)]`} aria-label="Site access">
      {!expanded ? !inRecording && <div className="flex items-center"><button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700" aria-expanded={false} aria-controls="site-access" onClick={openPanel}><UserRound size={18} aria-hidden="true" /><span>{status === "guest" ? "Sign in" : "Account"}</span></button>
        {/* The data-use disclosure stays one click from every public page while the panel is closed. */}
        <a className="inline-flex min-h-11 items-center rounded-lg px-3 text-xs text-slate-600 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700" href="/privacy">Privacy</a></div> : <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-slate-800">{status === "signed-in" ? "Your account" : status === "guest" ? "Sign in" : "Account"}</p>
        <button type="button" className="ml-auto flex h-11 w-11 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-slate-700" aria-label="Close site access" onClick={dismissPanel}><X size={18} aria-hidden="true" /></button>
        {status === "checking" && (
          <span role="status" className="text-xs tabular-nums text-slate-600">
            Checking account · {elapsedSeconds}s elapsed · Time remaining unknown
          </span>
        )}
        {status === "guest" && <span role="status" className="sr-only">Browsing as guest</span>}
        {status === "signed-in" && <span role="status" className="sr-only">Signed in</span>}
        {status === "error" && <span role="alert" className="text-xs text-rose-700">Account status unavailable</span>}
      </div>
      <p className="mt-2 text-xs leading-relaxed text-slate-600">
        {status === "signed-in" ? "You can save conversations privately in the cloud and open them across devices." : status === "guest" ? "Sign in to save conversations privately in the cloud and open them across devices. Without signing in, new conversations save in this browser unless you choose ephemeral mode." : status === "checking" ? "Checking your account on this site." : "We couldn't check whether you're signed in. Check the connection and try again."}
      </p>
      <a className="mt-2 inline-flex min-h-8 items-center text-xs font-medium text-slate-800 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700" href="/privacy">Privacy and data use</a>
      <div className="mt-3 flex flex-col items-start gap-2 text-xs font-medium">
        {status === "guest" && (
          <a className="inline-flex min-h-11 w-full items-center justify-center gap-3 rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-medium text-slate-800 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700" href="/signin-with-chatgpt?return_to=%2F" target="_top"><MessageCircle size={20} className="shrink-0" aria-hidden="true" /><span>Sign in with ChatGPT</span></a>
        )}
        <SitesGoogleSignIn available={status === "guest" && !signingOut} />
        {(status === "signed-in" || status === "guest") && (
          <button type="button" disabled={signingOut} title={status === "signed-in" ? "Sign out" : undefined} className={`inline-flex min-h-11 items-center text-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700 disabled:opacity-50 ${status === "signed-in" ? "w-11 justify-center rounded-full hover:bg-slate-100" : "underline underline-offset-2"}`} onClick={signOut}>{status === "guest" ? "Reset sign-in" : <><LogOut size={20} aria-hidden="true" /><span className="sr-only">Sign out</span></>}</button>
        )}
        {status === "error" && (
          <button type="button" className="inline-flex min-h-11 items-center text-slate-800 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700" onClick={retry}>Retry connection</button>
        )}
      </div>
      {signingOut && <div className="mt-2 text-xs">
        <p role="status" className="text-slate-600">Signing out · {signOutElapsed}s elapsed · Time remaining unknown</p>
        <button type="button" className="mt-1 text-slate-800 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-700" onClick={cancelSignOut}>Cancel sign-out</button>
      </div>}
      {signOutError && <p role="alert" className="mt-2 text-xs text-rose-700">{signOutError}</p>}
      {status === "error" && <p className="mt-2 text-xs text-slate-600">You can keep browsing public content and browser-local files.</p>}
      </>}
    </aside>
  );
}
