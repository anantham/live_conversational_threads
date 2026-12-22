import { resolveIdentity } from './auth.js';

// Tells the browser whether the signed-in account is the Site owner (LCT_MEETINGS_OWNER), so
// owner-only pages (intent signal review, ADR-013 amendment 2026-12-22) stay closed to everyone
// else. It exposes no owner identifier and no data; the data itself stays behind the owner's
// backend token on the tailnet.
export const SITE_OWNER_PATH = '/api/cloud/owner';
const OWNER = /^(google|chatgpt):.{1,255}$/;

function ownerJSON(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json',
    'Cache-Control': 'private, no-store', Vary: 'Cookie', 'X-Content-Type-Options': 'nosniff' } });
}

/**
 * True only when an owner is configured and the request's verified identity is that owner.
 * Throws when identity resolution itself fails, so the caller can report "unknown", not "no".
 */
export async function isSiteOwner(request, env) {
  const owner = env.LCT_MEETINGS_OWNER;
  if (typeof owner !== 'string' || !OWNER.test(owner)) return false;
  const identity = await resolveIdentity(request, env);
  if (!identity) return false;
  return `${identity.provider}:${identity.id}` === owner;
}

export async function handleSiteOwner(request, env) {
  if (new URL(request.url).pathname !== SITE_OWNER_PATH) return null;
  if (request.method !== 'GET') return ownerJSON(405, { error: 'Use GET.' });
  try {
    return ownerJSON(200, { owner: await isSiteOwner(request, env) });
  } catch (error) {
    console.warn(JSON.stringify({ event: 'site_owner_check_failed', error: error?.name || 'Error' }));
    return ownerJSON(503, { error: 'The owner check could not be completed.' });
  }
}
