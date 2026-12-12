/**
 * Resolves whether edits in ThreadsViewer stay in-memory only ("private", "public", or "memory")
 * or should be persisted to device storage (null).
 *
 * @param {{ privateMode?: boolean, publicId?: string | null, ephemeral?: boolean }} flags
 * @returns {"private" | "public" | "memory" | null}
 */
export function getViewOnlyMode({ privateMode, publicId, ephemeral }) {
  if (privateMode) return "private";
  if (publicId) return "public";
  if (ephemeral) return "memory";
  return null;
}

/**
 * Single persistence adapter for all ThreadsViewer document mutations (speaker rename,
 * boundary corrections, reactions, flags, epistemic lenses, and claim checks).
 *
 * Guarantees that private, public, and ephemeral maps never write to device storage or
 * trigger learned-preference / quality-ledger side effects.
 */
export function createDocumentPersistenceAdapter({ viewOnlyMode, setLibraryStatus, saveMap }) {
  return function saveDocumentEdit(
    updated,
    {
      savingMessage = null,
      savedMessage,
      failedMessage,
      viewOnlyMessage = null,
      ephemeralMessage = null,
      beforeSave = null,
    } = {},
  ) {
    if (viewOnlyMode) {
      const msg = viewOnlyMode === "memory"
        ? (ephemeralMessage ?? viewOnlyMessage)
        : viewOnlyMessage;
      if (msg) {
        setLibraryStatus({ state: viewOnlyMode, message: msg });
      }
      return { persisted: false, viewOnlyMode };
    }

    beforeSave?.(updated);
    if (savingMessage) {
      setLibraryStatus({ state: "saving", message: savingMessage });
    }
    const failed = typeof failedMessage === "function"
      ? failedMessage
      : () => `${failedMessage} Download the map to keep it.`;
    saveMap(updated, { saved: savedMessage, failed });
    return { persisted: true, viewOnlyMode: null };
  };
}
