import { useEffect } from 'react';
import { useSpeechDefault } from '../contexts/SpeechDefaultContext';

// Keeps the default speech order current while a page that uses it is open. Only those pages ask whether the
// M5 answers; reading a shared conversation never does. Nothing is asked once the person has chosen an order.
export function useTailnetDefault() {
  const speechDefault = useSpeechDefault();
  const watch = speechDefault?.watch;
  useEffect(() => watch?.(), [watch]);
  return speechDefault;
}
