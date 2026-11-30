// One bounded, page-memory handoff. Browser history receives only its random ID;
// no artifact, transcript or speaker data is serialized into router state.
let pending = null;

/** `audio`: the map was made from recorded or imported audio, so a copy may be saved in this browser. */
export function stageGeneratedMap(bundle, { audio = false } = {}) {
  const id = globalThis.crypto.randomUUID();
  pending = { id, bundle, audio };
  return id;
}

export function readGeneratedMap(id) {
  return typeof id === 'string' && pending?.id === id ? pending.bundle : null;
}

export function generatedMapHasAudio(id) {
  return typeof id === 'string' && pending?.id === id && pending.audio === true;
}

export function releaseGeneratedMap(id) {
  if (pending?.id === id) pending = null;
}
