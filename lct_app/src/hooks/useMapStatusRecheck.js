import { useEffect, useRef } from 'react';

/**
 * Asks `check` again every `intervalMs` while that is a number, and at once when the tab comes back into view.
 * One call at a time, none while the tab is hidden, and none once `intervalMs` is null: the call in flight is
 * aborted, so a late answer must look at its signal before it changes anything.
 */
export function useMapStatusRecheck(intervalMs, check) {
  const latest = useRef(check);
  latest.current = check;
  useEffect(() => {
    if (intervalMs == null) return undefined;
    let pending = null;
    async function ask() {
      if (pending || document.visibilityState === 'hidden') return;
      const controller = new AbortController();
      pending = controller;
      const deadline = setTimeout(() => controller.abort(), 8000);
      try { await latest.current(controller.signal); }
      catch (error) { if (!controller.signal.aborted) console.warn('[map setup] Automatic re-check failed:', error); }
      finally { clearTimeout(deadline); if (pending === controller) pending = null; }
    }
    const timer = setInterval(() => void ask(), intervalMs);
    const visible = () => void ask();
    document.addEventListener('visibilitychange', visible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', visible); pending?.abort(); };
  }, [intervalMs]);
}
