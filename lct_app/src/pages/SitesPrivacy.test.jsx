// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_LIMITS } from "../../sites/storagePolicy.js";
import SitesPrivacy from "./SitesPrivacy";
import AppRoutes from "../routes/AppRoutes";

let root;
let container;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllEnvs();
});

describe("Sites privacy disclosure", () => {
  it("gives a guest the private/public distinction, Google identity scope, and contact", async () => {
    await act(async () => root.render(<MemoryRouter><SitesPrivacy /></MemoryRouter>));
    expect(container.querySelector("h1")?.textContent).toBe("Privacy at Threads");
    expect(container.textContent).toContain("Opening a browser-local file does not upload or publish it automatically.");
    expect(container.textContent).toContain("Private saving requires sign-in");
    expect(container.textContent).toContain(`${STORAGE_LIMITS.maxFileBytes / 1048576} MiB, with ${STORAGE_LIMITS.maxOwnerBytes / 1048576} MiB per account and ${STORAGE_LIMITS.maxSiteBytes / 1048576} MiB shared`);
    expect(container.textContent).toContain("downloaded by anyone");
    expect(container.textContent).toContain("Google Gemini through Google AI Studio");
    expect(container.textContent).toContain("Claude through Anthropic");
    expect(container.textContent).toContain("in the selected order");
    expect(container.textContent).toContain("does not store the Google identity token");
    expect(container.querySelector('a[href="mailto:aditya@repub.live"]')).not.toBeNull();
  });

  // 2026-11-29 review (ORA-2): the page named Soniox and OpenAI as the only places audio goes. Audio imported
  // through OpenRouter reaches OpenRouter and Google, which runs the model.
  it("says audio imported through OpenRouter is passed on to Google, and what its routing setting does not promise", async () => {
    await act(async () => root.render(<MemoryRouter><SitesPrivacy /></MemoryRouter>));
    expect(container.textContent).toContain("OpenRouter receives the audio and passes it on to Google, which runs the Gemini 2.5 Flash model");
    expect(container.textContent).toContain("not a promise of zero retention");
    expect(container.textContent).toContain("Updated 17 December 2026");
    expect(container.textContent).toContain("An imported audio file is never sent to Soniox.");
  });

  it("says that the recording, import and Settings pages check for the operator's own speech server, and what that sends", async () => {
    await act(async () => root.render(<MemoryRouter><SitesPrivacy /></MemoryRouter>));
    expect(container.textContent).toContain("check whether the operator’s own speech server answers your browser");
    expect(container.textContent).toContain("The check contains no audio, text, key or cookie");
  });

  it("distinguishes bridge access and processing from sharing a recording", async () => {
    await act(async () => root.render(<MemoryRouter><SitesPrivacy /></MemoryRouter>));
    const text = container.textContent;
    expect(text).toContain("Browse can load the library list automatically");
    expect(text).toContain("Stopping a recording does not send a copy to the library");
    expect(text).toContain("Files & export");
    expect(text).toContain("Anyone with library access");
    expect(text).toContain("Signing out of the Site leaves the token in place");
    expect(text).toContain("Testing a different allowed address can send the saved token there");
    expect(text).toContain("Removing the token");
    expect(text).toContain("including a lost reply");
    expect(text).toContain("incomplete copy");
    expect(text).toContain("SraVaani");
    expect(text).toContain("M5 Ollama");
    expect(text).toContain("even if the previous provider already received them");
  });

  it("routes a direct /privacy visit in Sites mode without a session provider", async () => {
    vi.stubEnv("VITE_SITES_MODE", "true");
    await act(async () => root.render(<MemoryRouter initialEntries={["/privacy"]}><AppRoutes /></MemoryRouter>));
    expect(container.querySelector("h1")?.textContent).toBe("Privacy at Threads");
  });
});
