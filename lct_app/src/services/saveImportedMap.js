import { openThreadsArtifact, replaceSavedArtifact } from './threadsLibraryStore.js';

/**
 * Saves the map of an imported transcript. Saving again replaces the map this page saved before; a copy that was changed
 * since is not replaced without asking. Resolves to the record, or null when the answer was no and nothing was written.
 */
export async function saveImportedMap(bundle, source, ask = question => window.confirm(question)) {
  const { outcome, edited, record } = await openThreadsArtifact(bundle, source);
  if (outcome === 'new' || outcome === 'same') return record;
  // A second copy was kept on purpose, so it is asked about as well.
  if ((edited || record.copy) && !ask('Your library has another copy of this map, changed or kept by you. Replace it with this one? What is only in that copy will be lost.')) return null;
  try {
    return await replaceSavedArtifact(bundle, { ...source, asked: record });
  } catch (cause) {
    // Changed in another tab meanwhile: asked again, about the copy as it is now.
    if (cause?.record) return saveImportedMap(bundle, source, ask);
    throw cause;
  }
}
