// Test intent: lct_app/tests/intent/ranked-evidence.md
import { useEffect, useLayoutEffect, useRef } from "react";

/**
 * While `held`, pin a vertically centred element's top margin where it was at rest, so content that
 * opens inside it grows downward instead of moving what the pointer is on. A changed `layoutKey` or
 * container size means the resting place is unknown, so the element goes back to centring itself.
 */
export function useHeldTop(ref, held, layoutKey) {
  const rest = useRef(null);
  const sync = useRef(null);
  useLayoutEffect(() => {
    sync.current = () => {
      const el = ref.current;
      if (!el) return;
      const key = `${layoutKey}|${el.parentElement.offsetWidth}x${el.parentElement.offsetHeight}`;
      if (held && rest.current?.key === key) {
        el.style.marginTop = rest.current.top;
        return;
      }
      el.style.marginTop = "";
      rest.current = held ? null : { key, top: getComputedStyle(el).marginTop };
    };
    sync.current();
  });
  useEffect(() => {
    const onResize = () => sync.current?.();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
}
