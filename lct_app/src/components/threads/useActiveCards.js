// Test intent: lct_app/tests/intent/ranked-evidence.md ("When a card shows them")
import { useEffect, useLayoutEffect, useRef, useState } from "react";

const CARD = "[data-landscape-node]";

/**
 * Which landscape cards are active: the one under the pointer or picked with the arrow keys
 * (`activeId`), and the one holding focus (`focusedId`). Separate from the canvas's `hoveredId`, which
 * remembers where the arrow keys are after everything has left.
 *
 * Focus is read from the document, not inferred from blur: React reports no blur when the focused
 * control is removed, hidden or disabled (an expander that replaces itself, a menu that closes).
 */
export function useActiveCards(rootRef, visibleIds, surface) {
  const [activeId, setActiveId] = useState(null);
  const [focusedId, setFocusedId] = useState(null);
  // Cards that were open at some point since the pointer came onto the stage. They keep their lines'
  // space until it leaves, so closing one never pulls the card below from under the pointer.
  const [passedIds, setPassedIds] = useState(() => new Set());
  const pointed = useRef(null);
  const onStage = useRef(false);
  const focused = useRef(null);
  const openIds = [activeId, focusedId].filter((id) => id !== null);

  useEffect(() => {
    const root = rootRef.current;
    let moving = false; // between a focusout and its focusin, when the document has no focused element
    let frame = 0;
    let timer = 0;
    const cardOf = (el) => (root.contains(el) ? el.closest(CARD)?.dataset.landscapeNode ?? null : null);
    // Wherever focus goes, an arrow-picked card stops being active; the one under the pointer does not.
    const focusIsOn = (el) => {
      focused.current = cardOf(el);
      setFocusedId(focused.current);
      setActiveId(pointed.current);
    };
    const checkLost = () => {
      if (!moving && cardOf(document.activeElement) !== focused.current) focusIsOn(document.activeElement);
    };
    // A hidden or disabled control loses focus only when the page is next drawn.
    const checkAfterDraw = () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      frame = requestAnimationFrame(() => { timer = setTimeout(() => { moving = false; checkLost(); }); });
    };
    const onFocusIn = (e) => { moving = false; focusIsOn(e.target); };
    const onFocusOut = (e) => {
      if (e.relatedTarget) { moving = true; checkAfterDraw(); return; } // its focusin decides
      focusIsOn(document.activeElement); // nothing, or still e.target when it is the window that lost focus
    };
    const observer = new MutationObserver(() => { checkLost(); checkAfterDraw(); });
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "hidden", "open"] });
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
    };
  }, [rootRef]);

  // Cards that go away report no mouseleave, so anything remembered about them is dropped here.
  const visibleKey = visibleIds.join("\n");
  useLayoutEffect(() => {
    const shown = surface === "map" && visibleKey ? visibleKey.split("\n") : [];
    const keep = (id) => (shown.includes(id) ? id : null);
    if (!shown.length) onStage.current = false;
    pointed.current = keep(pointed.current);
    setActiveId(keep);
    setPassedIds((prev) => (prev.size ? new Set() : prev));
  }, [visibleKey, surface]);

  useLayoutEffect(() => {
    if (!onStage.current) return;
    const opened = [activeId, focusedId].filter((id) => id !== null && !passedIds.has(id));
    if (opened.length) setPassedIds(new Set([...passedIds, ...opened]));
  }, [activeId, focusedId, passedIds]);

  return {
    isActive: (id) => openIds.includes(id),
    isPassed: (id) => passedIds.has(id),
    pick: setActiveId,
    stageHandlers: {
      onMouseEnter: () => { onStage.current = true; setPassedIds(new Set(openIds)); },
      onMouseLeave: () => { onStage.current = false; setPassedIds(new Set()); },
    },
    cardHandlers: (id) => ({
      onMouseEnter: () => { pointed.current = id; setActiveId(id); },
      onMouseLeave: () => {
        if (pointed.current === id) pointed.current = null;
        setActiveId((prev) => (prev === id ? null : prev));
      },
    }),
  };
}
