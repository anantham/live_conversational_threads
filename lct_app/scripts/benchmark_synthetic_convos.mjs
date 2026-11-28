#!/usr/bin/env node
/**
 * Benchmarks LCT's live M5 FluidAudio STT + speakingDynamicsModel against synthetic
 * Kokoro-82M conversations with millisecond-exact ground truth.
 *
 * Usage:
 *   node scripts/benchmark_synthetic_convos.mjs [--dir /private/tmp/lct-synthetic-convos]
 */
import fs from 'node:fs';
import path from 'node:path';
import { buildSpeakingDynamics } from '../src/components/threads/speakingDynamicsModel.js';

const M5_URL = process.env.M5_STT_URL || 'https://adityas-macbook-pro.tail4741ad.ts.net:5443/v1/audio/transcriptions';
const dirIdx = process.argv.indexOf('--dir');
const DIR = dirIdx >= 0 && process.argv[dirIdx + 1] ? process.argv[dirIdx + 1] : '/private/tmp/lct-synthetic-convos';

async function transcribeWithM5(filePath) {
  const buf = fs.readFileSync(filePath);
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'audio/mp4' }), path.basename(filePath));
  form.append('response_format', 'verbose_json');
  form.append('diarize', 'true');
  const started = Date.now();
  const res = await fetch(M5_URL, { method: 'POST', body: form });
  if (!res.ok) throw new Error(`M5 STT HTTP ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return { data, ms: Date.now() - started };
}

function utterancesFromM5(data) {
  const segs = Array.isArray(data?.segments) ? data.segments : [];
  return segs.map((s, i) => ({
    id: `m5-${i + 1}`,
    speaker_id: String(s.speaker || 'Speaker 1'),
    speaker_name: String(s.speaker || 'Speaker 1'),
    timestamp_start: Number(s.start ?? 0),
    timestamp_end: Number(s.end ?? 0),
    text: String(s.text || '').trim(),
  })).filter(u => u.text);
}

function summarizeDynamics(label, dyn) {
  if (!dyn.available) return `${label}: unavailable (${dyn.reason})`;
  const solo = (dyn.floorPartition?.soloBySpeaker || []).map(s => `${s.speaker} ${s.pct}%`).join(', ');
  const dir = (dyn.directionalEntries || []).map(d => `${d.incoming}->${d.prior} (${d.total}: ${d.priorContinued} cont / ${d.incomingTookFloor} took)`).join('; ');
  return [
    `${label}: solo=[${solo}]`,
    `simul=${dyn.floorPartition?.simultaneousPct ?? 0}% (${dyn.floorPartition?.simultaneousSeconds ?? 0}s)`,
    `silence=${dyn.floorPartition?.silencePct ?? 0}% (${dyn.floorPartition?.silenceSeconds ?? 0}s)`,
    `overlaps=${dyn.totalOverlaps}`,
    `silences>=2.5s=${dyn.silences.length}`,
    `pacePeaks=${dyn.pacePeaks.length}`,
    dir ? `dir=[${dir}]` : '',
  ].filter(Boolean).join(' | ');
}

const gtFiles = fs.readdirSync(DIR).filter(f => f.endsWith('.ground_truth.json')).sort();
if (!gtFiles.length) {
  console.error(`No .ground_truth.json files found in ${DIR}`);
  process.exit(1);
}

for (const gtFile of gtFiles) {
  const gt = JSON.parse(fs.readFileSync(path.join(DIR, gtFile), 'utf8'));
  console.log(`\n=== ${gt.id} (${gt.total_duration_seconds}s · ${gt.utterances.length} GT turns) ===`);
  const gtDyn = buildSpeakingDynamics({ utterances: gt.utterances });
  console.log(' ', summarizeDynamics('GROUND TRUTH', gtDyn));

  try {
    const { data, ms } = await transcribeWithM5(gt.m4a_path);
    const m5Utterances = utterancesFromM5(data);
    const speakers = [...new Set(m5Utterances.map(u => u.speaker_name))];
    const m5Dyn = buildSpeakingDynamics({ utterances: m5Utterances });
    console.log(`  M5 STT: ${ms} ms · ${m5Utterances.length} segments · ${speakers.length} detected speakers (${speakers.join(', ')})`);
    console.log(' ', summarizeDynamics('M5 SEGMENTS ', m5Dyn));
    if (Array.isArray(data?.diarization) && data.diarization.length) {
      const rawDiar = data.diarization.map((d, i) => ({
        id: `d-${i + 1}`,
        speaker_id: String(d.speaker || '1'),
        speaker_name: String(d.speaker || '1'),
        timestamp_start: Number(d.start ?? 0),
        timestamp_end: Number(d.end ?? 0),
        text: 'speech',
      }));
      const rawDyn = buildSpeakingDynamics({ utterances: rawDiar });
      console.log(' ', summarizeDynamics('M5 RAW DIAR ', rawDyn));
    }

    // Check key phrase recall for expected claims/cruxes
    const fullText = (data.text || m5Utterances.map(u => u.text).join(' ')).toLowerCase();
    const probes = [
      ...(gt.expected?.factual_errors || []),
      ...(gt.expected?.agreement_cruxes || []),
      ...(gt.expected?.disagreement_cruxes || []),
    ];
    console.log(`  Transcript preview: "${(data.text || '').slice(0, 140).replace(/\s+/g, ' ')}..."`);
    if (probes.length) {
      console.log(`  Expected epistemic targets (${probes.length}): ${probes.join(' | ')}`);
    }
    void fullText;
  } catch (err) {
    console.error(`  M5 STT ERROR: ${err.message}`);
  }
}
