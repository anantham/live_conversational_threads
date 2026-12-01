import { mediaOffsetLabel } from "./mediaSeek";
import { normalizeSpeakerId } from "./speakerDisplay";

// Who a map shows. Intent: tests/intent/map-speakers.md. Everything here is for drawing only: stored ids never change.
// "segment-N:1" is voice 1 of one slice or part, and "tracker-N:1" is voice 1 after the server began counting again.
// Neither says that two of them are the same person, or different people, so without a name neither is shown.

const PREFIX = /^(?:segment|tracker)-\d+:(?=[^])/;
const NOBODY = new Set(["", "unknown", "unknown speaker", "unidentified", "unidentified speaker", "speaker", "speaker not identified",
  "speaker_unknown", "speaker_unk"]);
const CODE = /^(?=.*\d)[\w-]{16,}$/;
const MACHINE = [/^\d+$/, /^[A-Z]$/, /^[Ss]\d+$/, /^speaker[ _-]?(?:\d+|[a-z])$/i, /^spk[_-]?\d+$/i, CODE];

const text = (value) => (typeof value === "string" ? value.trim() : "");
const list = (value) => (Array.isArray(value) ? value.filter((row) => row && typeof row === "object") : []);
const baseOf = (id) => id.replace(/^(?:segment|tracker)-\d+:/, "").trim();
const isMachine = (id) => MACHINE.some((form) => form.test(id));
const flatNodes = (bundle) => list(Array.isArray(bundle?.graph_data) ? bundle.graph_data.flat() : null);

export const isNobody = (id) => NOBODY.has(baseOf(normalizeSpeakerId(id)).toLowerCase());

/** The name a row carries for its speaker: what a person typed, or what came with the source. */
function givenName(row) {
  const id = normalizeSpeakerId(row.speaker_id);
  const names = [text(row.speaker_name), text(row.speaker_display)]
    .filter((name) => name && !isNobody(name) && !PREFIX.test(name));
  const typed = row.speaker_source === "human_review";
  const name = typed ? names[0] : names.find((value) => value !== id && !isMachine(value));
  return name ? { name, typed } : null;
}

function givenNames(rows, nodes) {
  const found = new Map();
  for (const source of [nodes, rows]) for (const row of source) {
    const given = givenName(row);
    const id = normalizeSpeakerId(row.speaker_id);
    if (given && (given.typed || !found.get(id)?.typed)) found.set(id, given);
    // A name typed on a passage beats one typed on a node because passages come last.
  }
  return found;
}

const plainNumber = (digits) => digits.replace(/^0+(?=\d)/, "");
function ownWords(id) {
  const zeroBased = /^SPEAKER_(\d+)$/.exec(id) || /^spk[_-]?(\d+)$/i.exec(id);
  if (zeroBased) return `Speaker ${BigInt(zeroBased[1]) + 1n}`;
  if (/^\d+$/.test(id)) return `Speaker ${plainNumber(id)}`;
  if (/^[A-Z]$/.test(id)) return `Speaker ${id}`;
  if (/^[Ss]\d+$/.test(id)) return `Speaker ${id.toUpperCase()}`;
  const spoken = /^speaker[ _-]?(\d+|[a-z])$/i.exec(id);
  return spoken ? `Speaker ${plainNumber(spoken[1]).toUpperCase()}` : null;
}

function people(rowsIn, nodesIn) {
  const nodes = list(Array.isArray(nodesIn) ? nodesIn.flat() : null);
  const passages = list(rowsIn);
  // Older maps keep their passages inside the nodes.
  const rows = passages.length ? passages : nodes.flatMap((node) => [...list(node.source_turns), node]);
  const given = givenNames(rows, nodes);
  const ids = [...new Set(rows.map((row) => normalizeSpeakerId(row.speaker_id)))].filter((id) => !isNobody(id));
  // Only one numbering can say that two voices differ.
  const toldApart = ids.filter((id) => !PREFIX.test(id)).length >= 2;
  const shown = new Map();
  const unnamed = [];
  const taken = new Set([...rows, ...nodes].filter((row) => !normalizeSpeakerId(row.speaker_id)).map((row) => givenName(row)?.name));
  for (const id of ids) {
    const named = given.get(id)?.name;
    const unprefixed = !PREFIX.test(id);
    const words = named || (unprefixed && !isMachine(id) ? id : null);
    if (words) taken.add(words);
    else if (unprefixed && toldApart) unnamed.push(id);
    if (words || (unprefixed && toldApart)) shown.set(id, words);
  }
  const waiting = [];
  for (const id of unnamed) {
    const words = ownWords(id);
    if (!words || taken.has(words)) waiting.push(id);
    else { shown.set(id, words); taken.add(words); }
  }
  let next = 1;
  for (const id of waiting) {
    while (taken.has(`Speaker ${next}`)) next += 1;
    shown.set(id, `Speaker ${next}`);
    taken.add(`Speaker ${next}`);
  }
  return { shown, given };
}

/** Speaker id -> the words to show for it. An id that is missing is not shown. */
export const speakersToShow = (rows, nodes = []) => people(rows, nodes).shown;

/** The words for one row, or null. */
export function wordsForRow(row, shown) {
  const id = normalizeSpeakerId(row?.speaker_id);
  return (id ? shown.get(id) : row && givenName(row)?.name) || null;
}

const clone = (value) => {
  if (Array.isArray(value)) return value.map(clone);
  return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, clone(entry)])) : value;
};
const copies = new WeakMap();
const isCopy = new WeakSet();

/** A copy of a map to draw from: every speaker is the words to show, or nothing. Never save, send or rename it. */
export function readingCopy(bundle) {
  if (!bundle || typeof bundle !== "object" || isCopy.has(bundle)) return bundle;
  if (copies.has(bundle)) return copies.get(bundle);
  const { shown, given } = people(bundle.utterances, flatNodes(bundle));
  let allShown = true;
  const wordsForVoice = (voice) => {
    const words = shown.get(normalizeSpeakerId(voice)) || "";
    if (!words && !isNobody(voice)) allShown = false;
    return words;
  };
  const passageIds = new Set(list(bundle.utterances).map((row) => normalizeSpeakerId(row.speaker_id)));
  const draw = (row, passage) => {
    if (!row || typeof row !== "object") return row;
    const id = normalizeSpeakerId(row.speaker_id);
    // A name that only nodes carry is still a name; a bare voice that no passage has is nobody to the reader.
    const ownName = () => (passage || passageIds.has(id) || isNobody(id) ? null
      : givenName(row)?.name || (PREFIX.test(id) || isMachine(id) ? null : id));
    const words = wordsForRow(row, shown) || ownName();
    if (passage && !words && !isNobody(id)) allShown = false;
    const typed = Boolean(words) && ((id && given.get(id)) || givenName(row))?.typed === true;
    const copy = clone(row);
    delete copy.speaker_source;
    if (passage) copy.speaker_id = words;
    for (const key of ["speaker_id", "speaker_name", "speaker_display"]) if (key in copy) copy[key] = words;
    if (typed && row.speaker_source === "human_review") copy.speaker_source = "human_review";
    return copy;
  };
  const drawNode = (node) => {
    if (!node || typeof node !== "object") return node;
    const copy = draw(node);
    if (Array.isArray(node.source_turns)) copy.source_turns = node.source_turns.map((turn) => draw(turn));
    return copy;
  };
  // Nothing draws from source_tokens, and a long recording has tens of thousands of them.
  const { utterances, graph_data: graph, diarization } = bundle;
  const rest = { ...bundle };
  ["utterances", "graph_data", "diarization", "source_tokens"].forEach((key) => delete rest[key]);
  const copy = { ...bundle, ...clone(rest) };
  if (Array.isArray(utterances)) copy.utterances = utterances.map((row) => draw(row, true));
  if (Array.isArray(graph)) copy.graph_data = graph.map((entry) => (Array.isArray(entry) ? entry.map(drawNode) : drawNode(entry)));
  if (Array.isArray(diarization)) copy.diarization = diarization.map((entry) => (entry && typeof entry === "object"
    ? { ...clone(entry), speaker: wordsForVoice(entry.speaker) } : entry));
  copy.all_voices_shown = allShown && bundle.all_voices_shown !== false;
  copies.set(bundle, copy);
  isCopy.add(copy);
  return copy;
}

function firstWords(row) {
  const words = text(row.text).split(/\s+/).filter(Boolean);
  return words.length ? `“${words.slice(0, 5).join(" ")}${words.length > 5 ? "…" : ""}”` : "";
}

/** The voices a person can name. Ids are the original ones; labels say which voice it is without its code. */
export function speakersToName(bundle) {
  const rows = list(bundle?.utterances);
  const { shown, given } = people(rows, flatNodes(bundle));
  const voices = [];
  const seen = new Set();
  for (const row of rows) {
    const id = normalizeSpeakerId(row.speaker_id);
    if (isNobody(id) || seen.has(id)) continue;
    seen.add(id);
    voices.push({ id: row.speaker_id, key: id, row });
  }
  const holders = new Map();
  voices.forEach(({ key }) => { const name = given.get(key)?.name; holders.set(name, (holders.get(name) || 0) + 1); });
  const firstTime = new Map();
  rows.forEach((row) => {
    const time = mediaOffsetLabel(row.timestamp_start);
    const id = normalizeSpeakerId(row.speaker_id);
    if (time && !firstTime.has(id)) firstTime.set(id, time);
  });
  const used = new Set();
  const repeats = new Map();
  return voices.map(({ id, key, row }, index) => {
    const time = holders.get(given.get(key)?.name) > 1 ? firstTime.get(key) : null;
    const label = given.has(key) ? `${given.get(key).name}${time ? ` (${time})` : ""}`
      : shown.get(key)
      || (voices.length === 1 && !PREFIX.test(key) ? "Everyone who spoke" : "")
      || [mediaOffsetLabel(row.timestamp_start), firstWords(row)].filter(Boolean).join(" ")
      || `Voice ${index + 1}`;
    let unique = label;
    for (let count = repeats.get(label) || 2; used.has(unique); count += 1) {
      unique = `${label} (${count})`;
      repeats.set(label, count + 1);
    }
    used.add(unique);
    return { id, label: unique };
  });
}
