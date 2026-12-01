// Test intent:
// - Maps epistemic findings (contradictions/cruxes, implicit/normative assumptions, and
//   fact-checked claims with primary-source citations) onto live transcript lines so each
//   category can be toggled independently and highlighted in color while scrolling.
// - Strictly allows only http(s):// citation URLs.

function safeCitationUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function utteranceIdsFromItem(item) {
  const ids = new Set();
  const ranges = Array.isArray(item?.ranges) ? item.ranges : [];
  for (const r of ranges) {
    if (r?.from != null) ids.add(String(r.from));
    if (r?.to != null) ids.add(String(r.to));
  }
  if (item?.range && typeof item.range === 'object') {
    if (item.range.from != null) ids.add(String(item.range.from));
    if (item.range.to != null) ids.add(String(item.range.to));
  }
  if (Array.isArray(item?.utterance_ids)) {
    for (const id of item.utterance_ids) ids.add(String(id));
  }
  if (item?.utterance_id != null) ids.add(String(item.utterance_id));
  return [...ids];
}

function findLineIdForUtterances(ids, utterancesById, lines) {
  if (!lines.length) return null;
  for (const id of ids) {
    const utt = utterancesById.get(id);
    if (!utt) continue;
    const startMs = Number.isFinite(Number(utt.timestamp_start))
      ? Math.round(Number(utt.timestamp_start) * 1000)
      : Number.isFinite(Number(utt.startMs)) ? Number(utt.startMs) : null;
    if (startMs != null) {
      let best = null;
      let bestDist = Infinity;
      for (const line of lines) {
        if (!Number.isFinite(line.startMs)) continue;
        const dist = Math.abs(line.startMs - startMs);
        if (dist < bestDist) { bestDist = dist; best = line.id; }
      }
      if (best != null && bestDist <= 15_000) return best;
    }
    const snippet = String(utt.text || '').trim().slice(0, 32).toLowerCase();
    if (snippet.length >= 6) {
      const match = lines.find(line => String(line.text || '').toLowerCase().includes(snippet));
      if (match) return match.id;
    }
  }
  return null;
}

/** Resolve a pin against the current transcript, even when its lines have been resegmented. */
export function resolvePinLineId(pin, lines) {
  if (!lines.length) return null;
  if (Number.isFinite(pin.audioMs)) {
    const timed = lines.filter(line => Number.isFinite(line.startMs));
    let nearest = null, bestDistance = Infinity;
    for (const line of timed) {
      const end = Number.isFinite(line.endMs) ? Math.max(line.startMs, line.endMs) : line.startMs;
      const distance = Math.max(line.startMs - pin.audioMs, pin.audioMs - end, 0);
      // Prefer the named speaker (if stable) at a genuine overlap, then the latest turn start.
      const sameSpeaker = Boolean(pin.speaker && line.speaker === pin.speaker);
      const nearestSameSpeaker = Boolean(pin.speaker && nearest?.speaker === pin.speaker);
      const betterTie = sameSpeaker !== nearestSameSpeaker ? sameSpeaker : line.startMs > (nearest?.startMs ?? -Infinity);
      if (distance < bestDistance || (distance === bestDistance && betterTie)) {
        nearest = line;
        bestDistance = distance;
      }
    }
    // Provisional speech can be pinned before a matching line has reached the settled transcript.
    if (timed.length) return bestDistance <= 1_000 ? nearest.id : null;
  }
  return lines.some(line => line.id === pin.lineId) ? pin.lineId : lines.at(-1).id;
}

export function countLiveCheckCategories(bundle) {
  const ep = bundle?.epistemic;
  if (!ep || typeof ep !== 'object') return { contradictions: 0, assumptions: 0, factChecks: 0 };
  const tensionCruxes = Array.isArray(ep.cruxes)
    ? ep.cruxes.filter(c => c?.stance !== 'agreement').length
    : 0;
  const disputed = Array.isArray(ep.factual_claims)
    ? ep.factual_claims.filter(c => c?.provenance === 'disputed' || c?.status === 'disputed' || c?.external_verification?.status === 'contested').length
    : 0;
  const assumptions = Array.isArray(ep.normative_assumptions) ? ep.normative_assumptions.length : 0;
  const factChecks = Array.isArray(ep.factual_claims)
    ? ep.factual_claims.filter(c => c?.external_verification?.status).length
    : 0;
  return { contradictions: tensionCruxes + disputed, assumptions, factChecks };
}

/**
 * Returns a Map<lineId, Array<Annotation>> for the active toggles.
 * Annotation shape: { id, kind: 'contradiction' | 'assumption' | 'fact_check', stance?, badge, text, status?, sources?: [{title, url}] }
 */
export function buildTranscriptAnnotations(
  bundle,
  lines,
  { showContradictions = false, showAssumptions = false, showFactChecks = false } = {},
) {
  const result = new Map();
  const ep = bundle?.epistemic;
  if (!ep || !Array.isArray(lines) || !lines.length || (!showContradictions && !showAssumptions && !showFactChecks)) {
    return result;
  }
  const utterancesById = new Map((bundle.utterances || []).map(u => [String(u.id), u]));

  const push = (lineId, annotation) => {
    const target = lineId != null ? lineId : lines.at(-1)?.id;
    if (target == null) return;
    if (!result.has(target)) result.set(target, []);
    result.get(target).push(annotation);
  };

  if (showContradictions) {
    for (const [idx, crux] of (ep.cruxes || []).entries()) {
      const lineId = findLineIdForUtterances(utteranceIdsFromItem(crux), utterancesById, lines);
      const stance = crux?.stance === 'agreement' || crux?.stance === 'disagreement' || crux?.stance === 'open'
        ? crux.stance
        : crux?.provenance === 'disputed'
          ? 'disagreement'
          : 'open';
      const badge = stance === 'agreement'
        ? 'Agreement crux'
        : stance === 'disagreement'
          ? 'Disagreement crux'
          : 'Open hinge';
      push(lineId, {
        id: `crux-${crux.id || idx}`,
        kind: 'contradiction',
        stance,
        badge,
        text: crux.question || crux.summary || crux.note || crux.label || 'Tension flagged',
      });
    }
    for (const [idx, claim] of (ep.factual_claims || []).entries()) {
      if (claim?.provenance !== 'disputed' && claim?.status !== 'disputed') continue;
      const lineId = findLineIdForUtterances(utteranceIdsFromItem(claim), utterancesById, lines);
      push(lineId, {
        id: `disputed-${claim.id || idx}`,
        kind: 'contradiction',
        stance: 'disagreement',
        badge: 'Disputed in call',
        text: claim.statement || claim.claim || claim.note || 'Disputed statement',
      });
    }
  }

  if (showAssumptions) {
    for (const [idx, item] of (ep.normative_assumptions || []).entries()) {
      const lineId = findLineIdForUtterances(utteranceIdsFromItem(item), utterancesById, lines);
      push(lineId, {
        id: `assumption-${item.id || idx}`,
        kind: 'assumption',
        badge: 'Implicit assumption',
        text: item.statement || item.assumption || item.note || item.summary || item.label || 'Unstated premise',
      });
    }
  }

  if (showFactChecks) {
    for (const [idx, claim] of (ep.factual_claims || []).entries()) {
      const ext = claim?.external_verification;
      if (!ext?.status) continue;
      const lineId = findLineIdForUtterances(utteranceIdsFromItem(claim), utterancesById, lines);
      const sources = (Array.isArray(ext.sources) ? ext.sources : [])
        .map(s => {
          const url = safeCitationUrl(s?.url);
          if (!url) return null;
          return { title: String(s?.title || url).trim().slice(0, 80), url };
        })
        .filter(Boolean);
      const badge = ext.status === 'supported'
        ? (sources.length > 0 ? 'Supported · cited' : 'Supported (model)')
        : ext.status === 'contested'
          ? 'Factual error / contested'
          : 'Uncertain claim';
      push(lineId, {
        id: `fact-${claim.id || idx}`,
        kind: 'fact_check',
        status: ext.status,
        badge,
        text: ext.note || ext.summary || claim.statement || claim.claim || '',
        sources,
      });
    }
  }

  return result;
}
