import { useEffect } from 'react';

/**
 * Acquires a Screen Wake Lock (`navigator.wakeLock.request('screen')`) while `active` is true,
 * re-acquires it on `visibilitychange` when returning to a visible tab (e.g., iPad Safari),
 * and releases it cleanly when `active` turns false or the component unmounts.
 */
export function useScreenWakeLock(active) {
  useEffect(() => {
    if (!active) return undefined;
    const wakeLockApi = globalThis.navigator?.wakeLock;
    if (typeof wakeLockApi?.request !== 'function') return undefined;

    let cancelled = false;
    let sentinel = null;
    let requesting = false;

    const release = () => {
      const current = sentinel;
      sentinel = null;
      if (current && typeof current.release === 'function') {
        void current.release().catch(() => {});
      }
    };

    const acquire = async () => {
      if (cancelled || sentinel || requesting) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      requesting = true;
      try {
        const next = await wakeLockApi.request('screen');
        if (cancelled) {
          void next?.release?.().catch(() => {});
          return;
        }
        sentinel = next;
        next?.addEventListener?.('release', () => {
          if (sentinel === next) sentinel = null;
        });
      } catch {
        // Unsupported device policy, low battery, or permission refusal — fail silently.
      } finally {
        requesting = false;
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void acquire();
    };

    void acquire();
    document.addEventListener?.('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      document.removeEventListener?.('visibilitychange', onVisibilityChange);
      release();
    };
  }, [active]);
}
