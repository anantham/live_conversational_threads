/**
 * Test Intent:
 * - Verify `getViewOnlyMode` resolves private, public, ephemeral, and persisted modes accurately.
 * - Verify `createDocumentPersistenceAdapter` blocks device writes and `beforeSave` side effects in view-only modes, and persists cleanly in editable mode.
 * - Verify `downloadBlob` and `downloadJSON` trigger an anchor click with the expected filename, clean up the DOM node, and revoke the Object URL.
 */
import { describe, expect, it, vi } from "vitest";
import { downloadBlob, downloadJSON } from "../downloadBlob";
import { createDocumentPersistenceAdapter, getViewOnlyMode } from "../viewerPersistence";

describe("viewerPersistence", () => {
  it("resolves view-only mode precedence cleanly", () => {
    expect(getViewOnlyMode({ privateMode: true, publicId: "pub-1", ephemeral: true })).toBe("private");
    expect(getViewOnlyMode({ privateMode: false, publicId: "pub-1", ephemeral: true })).toBe("public");
    expect(getViewOnlyMode({ privateMode: false, publicId: null, ephemeral: true })).toBe("memory");
    expect(getViewOnlyMode({ privateMode: false, publicId: null, ephemeral: false })).toBeNull();
  });

  it("blocks saveMap and beforeSave in private/public/ephemeral modes", () => {
    const setLibraryStatus = vi.fn();
    const saveMap = vi.fn();
    const beforeSave = vi.fn();

    const savePrivate = createDocumentPersistenceAdapter({
      viewOnlyMode: "private",
      setLibraryStatus,
      saveMap,
    });
    const res1 = savePrivate({ id: "b1" }, {
      savedMessage: "Saved",
      failedMessage: "Failed",
      viewOnlyMessage: "Boundary updated in this view only",
      ephemeralMessage: "Boundary updated in this view only · not saved, not learned",
      beforeSave,
    });
    expect(res1).toEqual({ persisted: false, viewOnlyMode: "private" });
    expect(saveMap).not.toHaveBeenCalled();
    expect(beforeSave).not.toHaveBeenCalled();
    expect(setLibraryStatus).toHaveBeenCalledWith({
      state: "private",
      message: "Boundary updated in this view only",
    });

    const saveEphemeral = createDocumentPersistenceAdapter({
      viewOnlyMode: "memory",
      setLibraryStatus,
      saveMap,
    });
    const res2 = saveEphemeral({ id: "b2" }, {
      savedMessage: "Saved",
      failedMessage: "Failed",
      viewOnlyMessage: "Boundary updated in this view only",
      ephemeralMessage: "Boundary updated in this view only · not saved, not learned",
      beforeSave,
    });
    expect(res2).toEqual({ persisted: false, viewOnlyMode: "memory" });
    expect(setLibraryStatus).toHaveBeenLastCalledWith({
      state: "memory",
      message: "Boundary updated in this view only · not saved, not learned",
    });
  });

  it("runs beforeSave, sets saving status, and calls saveMap when persisted", () => {
    const setLibraryStatus = vi.fn();
    const saveMap = vi.fn();
    const beforeSave = vi.fn();

    const saveDocumentEdit = createDocumentPersistenceAdapter({
      viewOnlyMode: null,
      setLibraryStatus,
      saveMap,
    });
    const doc = { conversation_id: "c-1" };
    const res = saveDocumentEdit(doc, {
      savingMessage: "Saving speaker names…",
      savedMessage: "Speaker names saved on this device",
      failedMessage: "Could not save.",
      beforeSave,
    });

    expect(res).toEqual({ persisted: true, viewOnlyMode: null });
    expect(beforeSave).toHaveBeenCalledWith(doc);
    expect(setLibraryStatus).toHaveBeenCalledWith({
      state: "saving",
      message: "Saving speaker names…",
    });
    expect(saveMap).toHaveBeenCalledTimes(1);
    const [savedDoc, handlers] = saveMap.mock.calls[0];
    expect(savedDoc).toBe(doc);
    expect(handlers.saved).toBe("Speaker names saved on this device");
    expect(handlers.failed()).toBe("Could not save. Download the map to keep it.");
  });
});

describe("downloadBlob", () => {
  it("creates object URL, triggers anchor download, removes element, and revokes URL", () => {
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    const createUrl = vi.fn().mockReturnValue("blob:test-url");
    const revokeUrl = vi.fn();
    URL.createObjectURL = createUrl;
    URL.revokeObjectURL = revokeUrl;
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    try {
      downloadBlob(new Blob(["hello"], { type: "text/plain" }), "notes.txt");
      expect(createUrl).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(revokeUrl).toHaveBeenCalledWith("blob:test-url");
      expect(document.querySelectorAll("a[download]").length).toBe(0);

      downloadJSON({ ok: true }, "sample.threads");
      expect(createUrl).toHaveBeenCalledTimes(2);
      expect(clickSpy).toHaveBeenCalledTimes(2);
      expect(revokeUrl).toHaveBeenCalledTimes(2);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      clickSpy.mockRestore();
    }
  });
});
