// Transcribing a saved conversation again deletes rows that nothing brings back (graph_persistence.persist_graph),
// so the question names them. Keep the list in step with docs/API_DOCUMENTATION.md, "Calls That Overwrite".
const LOST = [
  "• the words, with every correction you made",
  "• the title, the speaker names, and the people picked for this conversation with their privacy choices",
  "• the map and its links",
  "• every analysis of the map",
].join("\n");

const ask = (intro) =>
  window.confirm(`${intro}\n\n${LOST}\n\nThere is no undo. The recording is kept. An export keeps the words and the map only. Only a database backup keeps everything.`);

export const confirmRetranscribe = () =>
  ask("Transcribe this conversation again from its recording? This replaces, for good:");

export const confirmApproveRevision = () =>
  ask("Approve this revision? The revised text itself is not applied. The recording is transcribed again, which replaces, for good:");
