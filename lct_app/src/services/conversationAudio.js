import { apiFetch, API_BASE_URL } from "./apiClient";

/**
 * The playable/downloadable URL for a conversation's stored recording, or null when the
 * backend has none.
 *
 * `GET /api/conversations/{id}/audio` cannot use the bearer header (it is loaded by <audio>
 * tags and plain links), so when the backend sets AUDIO_DOWNLOAD_TOKEN it requires that token
 * as a query parameter. Nothing in the bundle carries that token: the bearer-authenticated
 * `/audio/status` call returns a `download_url` that already includes it, so a signed-in page
 * receives it at run time (as ViewConversation's player already does). A bare
 * `/api/conversations/{id}/audio` link therefore 401s once the token is set.
 */
export async function conversationAudioUrl(conversationId, { fetcher = apiFetch } = {}) {
  const id = encodeURIComponent(String(conversationId || ""));
  const response = await fetcher(`/api/conversations/${id}/audio/status`, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Audio status request failed (HTTP ${response.status}).`);
  }
  const payload = await response.json();
  const url = String(payload?.download_url || "").trim();
  if (!url) return null;
  return /^https?:\/\//i.test(url) ? url : `${API_BASE_URL}${url}`;
}
