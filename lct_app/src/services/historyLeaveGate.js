/**
 * The one listener that can keep browser Back and Forward from the router. Import it before the router
 * starts (main.jsx does): in Chromium, popstate listeners on window run in the order they were added,
 * even capture ones, so a listener added when a page mounts runs after the router has already left it.
 */
let gate = null;

window.addEventListener('popstate', event => gate?.(event));

/** At most one page asks at a time. Returns the function that stops it. */
export function setHistoryLeaveGate(next) {
  gate = next;
  return () => { if (gate === next) gate = null; };
}
