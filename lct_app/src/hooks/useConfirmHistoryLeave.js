import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { setHistoryLeaveGate } from '../services/historyLeaveGate.js';

/**
 * Asks before browser Back or Forward leaves this page while `shouldAsk` is true. Link clicks and tab
 * close are the caller's. The app uses BrowserRouter, which has no blocker, and the browser moves before
 * it tells us. So a declined move is undone by the same number of entries, and the router is never told
 * of either step: the page stays mounted and nothing on it is interrupted.
 */
export function useConfirmHistoryLeave(shouldAsk, message) {
  const location = useLocation();
  const latest = useRef({ shouldAsk, message });
  const here = useRef({ pathname: location.pathname, idx: null });
  useLayoutEffect(() => { latest.current = { shouldAsk, message }; });
  // Runs only when the router moves, never during an undone step, so this is always this page's own entry.
  useLayoutEffect(() => {
    here.current = { pathname: window.location.pathname, idx: window.history.state?.idx ?? here.current.idx };
  }, [location.key]);
  useEffect(() => {
    let returning = false;
    const onPop = event => {
      const idx = window.history.state?.idx;
      if (window.location.pathname === here.current.pathname) {
        // Back on the page after a declined move: the router never left, so it has nothing to do.
        if (returning && idx === here.current.idx) event.stopImmediatePropagation();
        returning = false;
        return;
      }
      if (!latest.current.shouldAsk || window.confirm(latest.current.message)) { returning = false; return; }
      event.stopImmediatePropagation();
      returning = true;
      // Entries this app made carry an index; without one, the only safe guess is a single step Back.
      const steps = Number.isInteger(idx) && Number.isInteger(here.current.idx) ? here.current.idx - idx : 1;
      window.history.go(steps);
    };
    return setHistoryLeaveGate(onPop);
  }, []);
}
