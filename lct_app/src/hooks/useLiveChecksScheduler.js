import { useCallback, useEffect, useRef, useState } from 'react';
import {
  decideLiveChecks,
  nextLiveChecksFailure,
  runParallelLiveChecks,
  shouldStopLiveChecksRun,
  standingLiveChecksFailure,
} from '../services/cloud/liveChecksRunner.js';
import { withEpistemic } from '../services/cloud/bundleFieldMerge.js';

const IDLE_STATUS = { epistemicRunning: false, factCheckRunning: false, error: '' };

/**
 * Orchestrates background epistemic & fact-check runs during live recording,
 * keeping all in-flight cancellation, failure carry-over, and claim deduplication
 * state encapsulated outside `SitesNewConversation.jsx`.
 */
export function useLiveChecksScheduler({
  wantEpistemic,
  wantFacts,
  map,
  mapRef,
  recordingSource,
  routes,
  aliveRef,
  onEnrichedMap,
}) {
  const [status, setStatus] = useState(IDLE_STATUS);
  const [settledCount, setSettledCount] = useState(0);

  const controllerRef = useRef(null);
  const checkedClaimsRef = useRef(new Set());
  const verifiedClaimsRef = useRef(new Map());
  const lastCheckedLenRef = useRef(-1);
  const runRef = useRef(null);
  const failedRef = useRef(null);
  const wantsRef = useRef({ wantEpistemic, wantFacts });
  const onEnrichedRef = useRef(onEnrichedMap);
  onEnrichedRef.current = onEnrichedMap;

  const abort = useCallback(() => {
    controllerRef.current?.abort();
  }, []);

  const reset = useCallback(() => {
    controllerRef.current?.abort();
    runRef.current = null;
    checkedClaimsRef.current.clear();
    verifiedClaimsRef.current.clear();
    lastCheckedLenRef.current = -1;
    failedRef.current = null;
    setStatus(IDLE_STATUS);
  }, []);

  useEffect(() => {
    wantsRef.current = { wantEpistemic, wantFacts };
    const standing = standingLiveChecksFailure(failedRef.current, wantsRef.current);
    if (failedRef.current && !standing) {
      failedRef.current = null;
      setStatus(prev => ({ ...prev, error: '' }));
    }
    if (!wantEpistemic && !wantFacts) {
      failedRef.current = null;
      if (runRef.current) {
        runRef.current.controller.abort();
        runRef.current = null;
        setStatus(IDLE_STATUS);
      }
      return;
    }

    const inFlight = runRef.current;
    if (shouldStopLiveChecksRun(inFlight, { wantEpistemic, wantFacts })) {
      inFlight.controller.abort();
      runRef.current = null;
      setStatus(IDLE_STATUS);
    }

    if (!map || !recordingSource || !routes.length) return;

    const decision = decideLiveChecks({
      wantEpistemic,
      wantFacts,
      bundle: map,
      lastCheckedLength: lastCheckedLenRef.current,
      failed: failedRef.current,
      inFlightLength: runRef.current?.length ?? null,
      checkedClaims: checkedClaimsRef.current,
    });
    if (!decision.run) return;

    runRef.current?.controller.abort();
    const controller = new AbortController();
    const run = {
      controller,
      length: decision.length,
      checkFacts: decision.checkFacts,
      checkFallacies: decision.checkFallacies,
      analysisFor: decision.analysisFor,
    };
    runRef.current = run;
    controllerRef.current = controller;

    const carried = !decision.checkFallacies && failedRef.current?.length === decision.length ? failedRef.current : null;
    const carriedError = () => (carried && failedRef.current === carried ? carried.message || '' : '');

    void runParallelLiveChecks({
      source: recordingSource,
      bundle: map,
      routes,
      checkFallacies: decision.checkFallacies,
      checkFacts: decision.checkFacts,
      checkedClaims: checkedClaimsRef.current,
      verifications: verifiedClaimsRef.current,
      signal: controller.signal,
      onBundle: enriched => {
        if (!aliveRef.current || controller.signal.aborted) return;
        const merged = withEpistemic(mapRef.current || enriched, enriched.epistemic);
        onEnrichedRef.current(merged);
      },
      onEpistemicDone: () => {
        if (controller.signal.aborted) return;
        lastCheckedLenRef.current = decision.length;
        failedRef.current = null;
      },
      onStatus: nextStatus => {
        if (aliveRef.current && !controller.signal.aborted) {
          setStatus({ ...nextStatus, error: nextStatus.error || carriedError() });
        }
      },
    }).then(result => {
      if (runRef.current === run) runRef.current = null;
      if (!controller.signal.aborted) {
        failedRef.current = nextLiveChecksFailure(failedRef.current, {
          decision,
          result,
          wants: wantsRef.current,
        });
      }
      if (aliveRef.current && !runRef.current) {
        setSettledCount(n => n + 1);
      }
    });
  }, [wantEpistemic, wantFacts, map, mapRef, recordingSource, routes, aliveRef, settledCount]);

  return { status, reset, abort };
}
