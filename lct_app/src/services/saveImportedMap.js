import { openThreadsArtifact, replaceSavedArtifact } from './threadsLibraryStore.js';

/**
 * Saves the map of an imported transcript. Saving again replaces the map this page saved before; a copy that was changed
 * since is not replaced without asking. Resolves to the record, or null when the answer was no and nothing was written.
 */
export async function saveImportedMap(bundle, source, ask = question => window.confirm(question)) {
  const { outcome, edited, record } = await openThreadsArtifact(bundle, source);
  if (outcome === 'new' || outcome === 'same') return record;
  if (edited && !ask('The copy in your library was changed since you saved it. Replace it with this map? Your changes in it will be lost.')) return null;
  return replaceSavedArtifact(bundle, { ...source, asked: record });
}
