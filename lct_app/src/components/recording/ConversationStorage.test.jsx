// Test intent: tests/intent/cloud-audio-import.md. The page says when an original was left out of the saved copy.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { expect, it } from 'vitest';
import { ConversationStorageStatus } from './ConversationStorage.jsx';
it.each([[{ state: 'saved' }, /^Saved on this device/], [{ state: 'saved', audioLeftOut: true }, /^Transcript and map saved on this device\. The original audio could not be saved in this browser: keep your file\.Retry browser saving/]])('%j', async (status, text) => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement('div'), root = createRoot(container);
  await act(async () => root.render(<MemoryRouter><ConversationStorageStatus status={status} preference="local" onRetry={() => {}} /></MemoryRouter>));
  expect(container.textContent).toMatch(text);
  await act(async () => root.unmount());
});
