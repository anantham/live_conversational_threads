// @vitest-environment jsdom
// Test intent:
// - Settings → Prompts says it shows every prompt and wire default sent to AI and speech providers. The OpenRouter
//   Audio request is one of them (2026-11-29 review, ORA-2): the list must show where the recording goes
//   (OpenRouter, then Google, which runs the fixed model), that it carries an LLM prompt, and what
//   data_collection=deny does and does not promise.
// - The other rows stay as they were.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { SitesRuntimeContext } from '../../contexts/SitesRuntimeContext';
import { OPENROUTER_TRANSCRIBE_PROMPT } from '../../services/cloud/openRouterFileSession';
import SitesMapPrompts from './SitesMapPrompts';

let root, container;
beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<MemoryRouter>
    <SitesRuntimeContext.Provider value={{ preferences: { guidance: '' }, save() {}, storageError: '' }}>
      <SitesMapPrompts />
    </SitesRuntimeContext.Provider>
  </MemoryRouter>));
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
// The text of one request's row; empty when the list has no such request.
const requestRow = name => [...container.querySelectorAll('dt')].find(node => node.textContent.includes(name))?.parentElement.textContent ?? '';

it('lists the OpenRouter Audio request: where the recording goes, its prompt and its privacy setting', () => {
  const row = requestRow('OpenRouter Audio');
  expect(row).toContain('POST https://openrouter.ai/api/v1/chat/completions');
  expect(row).toContain('Model: google/gemini-2.5-flash, run by Google: OpenRouter passes the audio on to Google');
  expect(row).toContain('provider.data_collection=deny');
  expect(row).toContain('not zero data retention');
  expect(row).toContain('LLM prompt: “Transcribe this audio verbatim');
  // The whole prompt the request carries, not a summary of it.
  expect(row).toContain(`LLM prompt: “${OPENROUTER_TRANSCRIBE_PROMPT}”`);
  expect(row).not.toContain('no LLM prompt used');
});

it('keeps the other speech requests as they were', () => {
  expect(requestRow('(Soniox)')).toContain('no LLM prompt used');
  expect(requestRow('(OpenAI)')).toContain('POST https://api.openai.com/v1/audio/transcriptions');
});
