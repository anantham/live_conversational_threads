// @vitest-environment jsdom
// Test intent:
// - A pause next to a passage with no identified speaker is shown as such, never as "<speaker> answered".
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ConversationTimelineView from "./ConversationTimelineView";
import { UNATTRIBUTED_SPEAKER } from "../../services/speakerDisplay.js";

describe("ConversationTimelineView silences", () => {
  let host;
  let root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
  });

  const silenceRows = (bundle) => {
    act(() => root.render(<ConversationTimelineView bundle={bundle} nodes={[]} speakerDisplayNames={{ "1": "Maya", "2": "Devon" }} />));
    const tab = [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("Silences"));
    act(() => tab.click());
    return [...host.querySelectorAll('section[aria-label="Speaking dynamics"] li')].map((li) => li.textContent);
  };

  it("says the speaker was not identified instead of claiming an answer", () => {
    const rows = silenceRows({
      utterances: [
        { id: "u1", speaker_id: "1", timestamp_start: 0, timestamp_end: 8, text: "Did the synthetic budget pass the review?" },
        { id: "u2", speaker_id: UNATTRIBUTED_SPEAKER, timestamp_start: 11, timestamp_end: 11.6, text: "Yes." },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("not known if the speaker changed");
    expect(rows[0]).not.toContain("answered");
  });

  it("still says who answered when both speakers are known", () => {
    const rows = silenceRows({
      utterances: [
        { id: "u1", speaker_id: "1", timestamp_start: 0, timestamp_end: 8, text: "Did the synthetic budget pass the review?" },
        { id: "u2", speaker_id: "2", timestamp_start: 11, timestamp_end: 13, text: "It did, with one change." },
      ],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("Devon answered");
  });
});
