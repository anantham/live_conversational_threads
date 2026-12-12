import { useCallback, useEffect, useReducer, useRef } from 'react';

export const INITIAL_START_FLOW_STATE = {
  phase: 'idle', // 'idle' | 'checking' | 'ready'
  action: 'start', // 'start' | 'resume' | 'fill' | 'finish'
};

/**
 * Explicit state machine for the pre-Start M5 reachability check.
 * Replaces four overlapping flags/refs (`startPressed`, `askingStart`, `startAsked`, `wanted`).
 */
export function startFlowReducer(state, event) {
  switch (event.type) {
    case 'BEGIN_CHECK':
      if (state.phase === 'checking') return state;
      return { phase: 'checking', action: event.action || 'start' };
    case 'CHECK_DONE':
      if (state.phase !== 'checking') return state;
      return { phase: 'ready', action: state.action };
    case 'CHECK_CANCELLED':
      return { phase: 'idle', action: state.action };
    case 'CONSUMED':
      if (state.phase !== 'ready') return state;
      return { phase: 'idle', action: state.action };
    default:
      return state;
  }
}

/**
 * Coordinates the optional pre-Start M5 check so Start/Resume/Fill/Finish runs in a render
 * that already reflects the latest speech provider availability.
 */
export function useStartFlowState({ onReady, aliveRef, visitRef }) {
  const [state, dispatch] = useReducer(startFlowReducer, INITIAL_START_FLOW_STATE);
  const checkingRef = useRef(false);
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const trigger = useCallback(async ({ action = 'start', shouldCheck, runCheck }) => {
    if (checkingRef.current) return;
    if (!shouldCheck) {
      onReadyRef.current(action);
      return;
    }
    const here = visitRef.current;
    checkingRef.current = true;
    dispatch({ type: 'BEGIN_CHECK', action });
    try {
      await runCheck();
    } finally {
      checkingRef.current = false;
    }
    if (!aliveRef.current) return;
    if (here === visitRef.current) {
      dispatch({ type: 'CHECK_DONE' });
    } else {
      dispatch({ type: 'CHECK_CANCELLED' });
    }
  }, [aliveRef, visitRef]);

  useEffect(() => {
    if (state.phase !== 'ready') return;
    dispatch({ type: 'CONSUMED' });
    onReadyRef.current(state.action);
  }, [state.phase, state.action]);

  return {
    askingStart: state.phase === 'checking',
    trigger,
  };
}
