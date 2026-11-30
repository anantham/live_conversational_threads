const label = (value) => typeof value === "string" ? value.trim() : "";

/**
 * Speaker of a passage a diarized transcript left without a speaker. It must not look like an id a
 * provider issues (FluidAudio "1", Gemini "Speaker 1", pyannote "SPEAKER_00"), and it starts with
 * "Speaker " so the transcript panel shows it as it is.
 */
export const UNATTRIBUTED_SPEAKER = "Speaker not identified";

/** A speaker id as a trimmed string. Numeric 0 stays "0"; only null, undefined or blank is missing (""). */
export const normalizeSpeakerId = (value) => (value == null ? "" : String(value).trim());

/** Current, artifact-local display names keyed by immutable speaker IDs. */
export function buildSpeakerDisplayNames(utterancesOrBundle, nodes = []) {
  const bundle = Array.isArray(utterancesOrBundle) ? null : utterancesOrBundle;
  const utterances = bundle ? bundle.utterances : utterancesOrBundle;
  const graphNodes = bundle ? bundle.graph_data : nodes;
  const names = new Map();
  const add = (row) => {
    const id = label(row?.speaker_id);
    if (!id) return;
    const name = label(row?.speaker_name) || label(row?.speaker_display);
    if (name && name !== id) names.set(id, name);
  };
  (Array.isArray(graphNodes) ? graphNodes.flat() : []).forEach(add);
  (Array.isArray(utterances) ? utterances : []).forEach(add);
  return names;
}

const numbered = (id) => (/^Speaker\b/i.test(id) ? id : `Speaker ${id}`);

/**
 * What a live recording shows for a speaker: the name given to them, else a readable form of the id.
 * Two internal prefixes keep reused speaker numbers apart, and neither is shown as it is. "segment-N:" is a
 * part of the recording whose numbers stand alone. "tracker-N:" is the numbering the M5 began again after its
 * speaker tracker was reset (a pause of over five minutes, or a server restart).
 */
export function speakerLabel({ speaker, displaySpeaker }, names) {
  if (names?.[speaker]) return names[speaker];
  if (displaySpeaker) return displaySpeaker;
  const [, kind, number, id] = /^(segment|tracker)-(\d+):(.+)$/.exec(speaker) || [];
  if (!kind) return numbered(speaker);
  return `${numbered(id)} · ${kind === "segment" ? `part ${number}` : `after reset ${number}`}`;
}

export function speakerDisplayName(names, speakerId) {
  const id = label(speakerId);
  return names?.get(id) || id || "Unknown speaker";
}

/** Only speaker prefixes at the start of a source line may be substituted. */
export function transcriptSpeakerLabels(transcript, names) {
  if (typeof transcript !== "string" || !names?.size) return [];
  const replacements = [];
  let lineStart = 0;
  for (const line of transcript.split("\n")) {
    // Current export: [SPEAKER_00] words. Older source: [time] SPEAKER_00: words.
    const forms = [
      /^(\[[^\]\r\n]*\]\s+)([^:\r\n]+)(?=:\s)/,
      /^(\[)([^\]\r\n]+)(?=\](?:\s|$))/,
      /^()(\S[^:\r\n]*)(?=:\s)/,
    ];
    for (const form of forms) {
      const match = form.exec(line);
      if (!match) continue;
      const raw = match[2];
      const id = raw.trim();
      const replacement = names.get(id);
      if (replacement && replacement !== id) {
        const start = lineStart + match[1].length + raw.indexOf(id);
        replacements.push({ start, end: start + id.length, speakerId: id, text: replacement });
        break;
      }
    }
    lineStart += line.length + 1;
  }
  return replacements;
}
