import { useCallback, useRef, useState } from 'react';

const NO_SAMPLES = Object.freeze({});

/** Vectors belong to one recording and never enter the transcript or archive. */
export function useVoiceIdentity(recordingId) {
  const [enabled, setEnabled] = useState(false);
  const [evidence, setEvidence] = useState(null);
  const activeRecording = useRef(recordingId);
  activeRecording.current = recordingId;
  const collect = useCallback((sourceId, values) => {
    if (!sourceId || sourceId !== activeRecording.current || !values.length) return;
    setEvidence(previous => {
      const next = previous?.sourceId === sourceId ? { ...previous.samples } : {};
      for (const sample of values) {
        const old = next[sample.speaker];
        if (!old || sample.cohesion > old.cohesion) next[sample.speaker] = sample;
      }
      return { sourceId, samples: next };
    });
  }, []);
  const reset = useCallback(() => { setEvidence(null); setEnabled(false); }, []);
  return {
    enabled, setEnabled, collect, reset,
    samples: evidence && evidence.sourceId === recordingId ? evidence.samples : NO_SAMPLES,
  };
}
