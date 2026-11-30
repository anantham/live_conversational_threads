import { createContext, useContext } from 'react';

// Kept apart from SitesRuntimeContext: permissions given on a page are tied to that object's identity, and an
// answer about the tailnet that changes nothing the page named must not clear them.
export const SpeechDefaultContext = createContext(null);
export const useSpeechDefault = () => useContext(SpeechDefaultContext);
