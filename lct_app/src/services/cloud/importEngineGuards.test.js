// Test intent: tests/intent/cloud-audio-import.md. Each engine refuses a file over its own limit before it reads or
// sends anything, also when the page did not stop it, and says which limit it was.
import { afterEach, expect, it, vi } from 'vitest';
import { GeminiFileSession } from './geminiFileSession.js';
import { IMPORT_ENGINES } from './importEngines.js';
import { OpenAIFileSession } from './openAiFileSession.js';
import { OpenRouterFileSession } from './openRouterFileSession.js';
afterEach(() => vi.unstubAllGlobals());
it.each([['openai', OpenAIFileSession, '25 MB'], ['gemini', GeminiFileSession, '14 MiB'], ['openrouter', OpenRouterFileSession, '20 MiB']])('%s', async (id, Session, limit) => {
  vi.stubGlobal('fetch', vi.fn());
  const file = new File(['synthetic'], 'long.mp3', { type: 'audio/mpeg' });
  Object.defineProperty(file, 'size', { value: IMPORT_ENGINES[id].maxBytes + 1 });
  file.arrayBuffer = vi.fn();
  const session = new Session({ key: 'synthetic', onStage() {}, onAudio() {}, onTranscript() {} });
  const failure = await session.start({ file }).then(() => null, error => error);
  expect(failure).toMatchObject({ reason: 'too_large', canTryNext: true });
  expect(failure.message).toContain(limit);
  expect(fetch).not.toHaveBeenCalled();
  expect(file.arrayBuffer).not.toHaveBeenCalled();
});
