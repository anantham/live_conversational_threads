// @vitest-environment node
// Test intent: lct_app/tests/intent/intent-signals-review.md. When identity resolution itself fails,
// the owner check answers 503 (unknown), never a 200 "not the owner", and never true.
import { expect, it, vi } from 'vitest';

vi.mock('../../sites/auth.js', () => ({ resolveIdentity: vi.fn(async () => { throw new Error('session store unavailable'); }) }));
const { handleSiteOwner } = await import('../../sites/siteOwner.js');
const { readSiteOwner } = await import('./intentSignalsReview.js');

it('reports a failed identity check as unavailable, not as a refusal', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const response = await handleSiteOwner(new Request('https://fixture.example/api/cloud/owner'), { LCT_MEETINGS_OWNER: 'chatgpt:synthetic-owner' });
  expect(response.status).toBe(503);
  expect(await response.clone().json()).toEqual({ error: 'The owner check could not be completed.' });
  expect(await readSiteOwner(async () => response)).toBe('unknown');
});
