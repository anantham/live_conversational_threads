// Getting live checks past the Site's admission: the Worker refuses a call that starts too soon after another
// one (a map update, or another live check) or while every slot is taken. Such a refusal (429) comes before any
// provider call, so nothing was sent or spent and the call can simply be made again.
// Test intent: liveChecksAdmission.test.js
import { admissionRetryDelays, detailPacing, sleep } from './glanceDetailPipeline.js';
import { isSharedBudgetBusy, isSharedBudgetRefusal } from './openRouterClient.js';

/** True when pacing, a taken slot or the attempt limit refused the call; the shared budget is not part of this. */
export const isNotAdmitted = error => error?.status === 429 && error.code === 'attempt_limit';

/**
 * True for a call the Worker says it did not admit: no provider was asked. The Worker's own code decides, never a bare
 * 429, which something in between could send after a call was made and paid for.
 */
export const isAdmissionRefusal = error => isNotAdmitted(error)
  || isSharedBudgetBusy(error) || isSharedBudgetRefusal(error);

// Two checks meeting is ordinary and over in about two seconds; a longer wait is worth a word on the page.
const WAIT_NOTICE_MS = 4_000;
export const LIVE_CHECK_WAITING = 'The Site is busy with other AI calls. This check will try again by itself.';

export const liveChecksIntervalMs = routes => detailPacing(routes).intervalMs;

/**
 * One run's way in. Every call goes through `call`, which starts it at least `intervalMs` after the previous one
 * and, when the Site refuses it at admission, waits and makes it again for as long as a stuck slot can be held
 * (admissionRetryDelays). A final shared-budget refusal, and anything that reached a provider, is thrown at once.
 * `stop` ends the waits of the other calls; the user's `signal` ends all of them.
 */
export function createLiveChecksAdmission({ routes, signal, intervalMs = liveChecksIntervalMs(routes), retryMs, budgetMs, onWaiting }) {
  const delays = admissionRetryDelays(retryMs, budgetMs);
  const stopped = new AbortController();
  let lastStart = -Infinity;
  const takeTurn = () => {
    const now = Date.now();
    lastStart = Math.max(now, lastStart + intervalMs);
    return lastStart - now;
  };
  return {
    stop: () => stopped.abort(),
    async call(make) {
      for (let tries = 0; ; tries += 1) {
        const wait = takeTurn();
        if (wait > 0) await sleep(wait, signal, stopped.signal); // a call whose turn it is starts at once
        if (signal?.aborted || stopped.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        try {
          return await make();
        } catch (error) {
          if (signal?.aborted || !isAdmissionRefusal(error) || isSharedBudgetRefusal(error) || tries >= delays.length) throw error;
          if (delays[tries] >= WAIT_NOTICE_MS) onWaiting?.();
          await sleep(delays[tries], signal, stopped.signal);
        }
      }
    },
  };
}
