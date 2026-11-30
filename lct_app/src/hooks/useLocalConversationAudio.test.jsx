// Test intent: see useLocalConversationAudio.js. A stub stands in for the browser store; no audio plays.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as playable from "../services/cloud/playableAudio";
import { playableLocalAudio, useLocalConversationPlayback } from "./useLocalConversationAudio";

const part = (number, size = 4) => ({ number, blob: new Blob([new Uint8Array(size)], { type: "audio/webm" }), complete: true });
const saved = (segments, complete = true) => ({ audio: { ...segments.at(-1), segments, complete } });

describe("which saved audio can be played against the map", () => {
  it("accepts complete audio only, and several parts only when they are WebM", () => {
    expect(playableLocalAudio(saved([part(1)]))).toHaveLength(1);
    expect(playableLocalAudio(saved([part(1), part(2)]))).toHaveLength(2);
    expect(playableLocalAudio(saved([part(1), { ...part(2), blob: new Blob(["x"], { type: "audio/mp4" }), mimeType: "audio/mp4" }]))).toBeNull();
    expect(playableLocalAudio(saved([part(1), { ...part(2), complete: false }]))).toBeNull();
    expect(playableLocalAudio(saved([part(1)], false))).toBeNull();
    expect(playableLocalAudio(saved([part(1, 0)]))).toBeNull();
    expect(playableLocalAudio(null)).toBeNull();
  });
});

describe("useLocalConversationPlayback", () => {
  let root, host, created, revoked, latest;
  // eslint-disable-next-line react/prop-types
  function Probe({ id, enabled = true, read }) { latest = useLocalConversationPlayback(id, enabled, read).url; return null; }
  const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true; created = []; revoked = []; latest = undefined;
    const NativeURL = globalThis.URL;
    vi.stubGlobal("URL", class extends NativeURL {
      static createObjectURL = () => { const url = `blob:audio-${created.length + 1}`; created.push(url); return url; };
      static revokeObjectURL = (url) => revoked.push(url);
    });
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

  it("reads the store once per conversation, so re-rendering after a map edit keeps the same audio", async () => {
    const read = vi.fn(async () => saved([part(1)]));
    await act(async () => root.render(<Probe id="c1" read={read} />)); await flush();
    expect(latest).toBe("blob:audio-1");
    for (let i = 0; i < 3; i += 1) { await act(async () => root.render(<Probe id="c1" read={read} />)); await flush(); }
    expect(read).toHaveBeenCalledTimes(1);
    expect(latest).toBe("blob:audio-1");
    expect(revoked).toEqual([]);
  });

  it("releases the old audio when the conversation changes or the viewer closes", async () => {
    const read = vi.fn(async () => saved([part(1)]));
    await act(async () => root.render(<Probe id="c1" read={read} />)); await flush();
    await act(async () => root.render(<Probe id="c2" read={read} />)); await flush();
    expect(revoked).toEqual(["blob:audio-1"]);
    expect(latest).toBe("blob:audio-2");
    await act(async () => root.unmount()); root = createRoot(host);
    expect(revoked).toEqual(["blob:audio-1", "blob:audio-2"]);
  });

  it("does not read the store at all when disabled, as for a public copy", async () => {
    const read = vi.fn(async () => saved([part(1)]));
    await act(async () => root.render(<Probe id="c1" enabled={false} read={read} />)); await flush();
    expect(read).not.toHaveBeenCalled();
    expect(latest).toBe("");
  });

  it("offers nothing for parts that cannot be joined, or when the store fails", async () => {
    await act(async () => root.render(<Probe id="c1" read={async () => saved([part(1), part(2)])} />)); await flush();
    expect(latest).toBe("");
    await act(async () => root.render(<Probe id="c2" read={async () => { throw new Error("blocked"); }} />)); await flush();
    expect(latest).toBe("");
    expect(created).toEqual([]);
  });

  it("never returns an address it has released: not on coming back, nor after being off", async () => {
    const seen = [];
    // eslint-disable-next-line react/prop-types
    function Recorder({ id, enabled = true, read }) { const { url } = useLocalConversationPlayback(id, enabled, read); seen.push(url); return null; }
    const first = async () => saved([part(1)]), never = () => new Promise(() => {});
    await act(async () => root.render(<Recorder id="c1" read={first} />)); await flush();
    expect(seen.at(-1)).toBe("blob:audio-1");
    await act(async () => root.render(<Recorder id="c2" read={never} />)); seen.length = 0;
    await act(async () => root.render(<Recorder id="c1" read={never} />)); await flush();
    expect(revoked).toContain("blob:audio-1"); expect(seen.filter(Boolean)).toEqual([]);
    await act(async () => root.render(<Recorder id="c3" read={first} />)); await flush();
    await act(async () => root.render(<Recorder id="c3" enabled={false} read={first} />)); seen.length = 0;
    await act(async () => root.render(<Recorder id="c3" read={never} />)); await flush();
    expect(seen.filter(Boolean)).toEqual([]);
  });

  it("stops preparing audio that nobody waits for any more", async () => {
    let keepGoing, read;
    const prepare = vi.spyOn(playable, "preparePlayableAudio").mockImplementation((_parts, options) => { keepGoing = options.keepGoing; return new Promise(() => {}); });
    read = vi.fn(async () => saved([part(1), part(2)]));
    await act(async () => root.render(<Probe id="c1" read={read} />)); await flush();
    expect(keepGoing()).toBe(true);
    const first = keepGoing;
    await act(async () => root.render(<Probe id="c2" read={read} />)); await flush();
    expect(first()).toBe(false);
    expect(prepare).toHaveBeenCalledTimes(2);
    prepare.mockRestore();
  });

  it('never returns the previous conversation\'s URL in the render after a switch', async () => {
    const seen = [];
    // eslint-disable-next-line react/prop-types
    function Recorder({ id, read }) { const { url } = useLocalConversationPlayback(id, true, read); seen.push([id, url]); return null; }
    const read = vi.fn(async () => saved([part(1)]));
    await act(async () => root.render(<Recorder id="c1" read={read} />)); await flush();
    await act(async () => root.render(<Recorder id="c2" read={read} />));
    expect(seen.filter(([id, url]) => id === "c2" && url === "blob:audio-1")).toEqual([]);
  });
});
