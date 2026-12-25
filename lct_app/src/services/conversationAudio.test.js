import { describe, expect, it, vi } from "vitest";

vi.mock("./apiClient", () => ({ apiFetch: vi.fn(), API_BASE_URL: "https://backend.example" }));

import { conversationAudioUrl } from "./conversationAudio";

const reply = (status, body) => vi.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body });

describe("conversationAudioUrl", () => {
  it("returns the status call's tokenized URL against the backend origin", async () => {
    const fetcher = reply(200, { download_url: "/api/conversations/a%2Fb/audio?token=t" });
    await expect(conversationAudioUrl("a/b", { fetcher })).resolves.toBe("https://backend.example/api/conversations/a%2Fb/audio?token=t");
    expect(fetcher).toHaveBeenCalledWith("/api/conversations/a%2Fb/audio/status", { cache: "no-store" });
  });

  it("keeps an absolute URL as given", async () => {
    const fetcher = reply(200, { download_url: "https://elsewhere.example/x?token=t" });
    await expect(conversationAudioUrl("c", { fetcher })).resolves.toBe("https://elsewhere.example/x?token=t");
  });

  it("returns null when there is no stored recording", async () => {
    await expect(conversationAudioUrl("c", { fetcher: reply(200, { download_url: null }) })).resolves.toBeNull();
  });

  it("fails loudly when the status call is refused", async () => {
    await expect(conversationAudioUrl("c", { fetcher: reply(401, {}) })).rejects.toThrow("HTTP 401");
  });
});
