#!/usr/bin/env python3
"""
Generate local multi-speaker synthetic conversations using Kokoro-82M ONNX + ffmpeg.
Produces:
  - <name>.wav (16kHz mono PCM, ready for Chromium --use-file-for-fake-audio-capture live streaming)
  - <name>.m4a (AAC, ready for LCT Audio Import)
  - <name>.ground_truth.json (exact turn start/end timestamps, overlaps, silences, and expected epistemic targets)
"""
import argparse
import json
import os
import subprocess
import tempfile
from pathlib import Path

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro

MODEL_PATH = Path("/private/tmp/lct-tts-models/kokoro-v1.0.onnx")
VOICES_PATH = Path("/private/tmp/lct-tts-models/voices-v1.0.bin")
OUT_DIR = Path("/private/tmp/lct-synthetic-convos")

CONVERSATIONS = {
    "01_coliving_cruxes_and_facts": {
        "title": "Co-Living Lease, Cruxes & Factual Inconsistencies",
        "expected": {
            "agreement_cruxes": ["12-month trial lease with 60-day exit clause"],
            "disagreement_cruxes": ["quiet hours and overnight guest policy"],
            "open_hinges": ["solo deposit funding vs shared buy-in pool"],
            "normative_assumptions": [
                "caring about community requires attending every weekly house dinner",
                "spending more on rent is always irresponsible",
            ],
            "factual_errors": [
                "California rent control caps every San Francisco apartment at 2 percent per year regardless of age",
                "in-call contradiction on security deposit ($3,000 vs $5,000)",
            ],
            "verified_facts": ["BART from Mission to downtown San Francisco takes about 10 minutes"],
        },
        "turns": [
            {"speaker": "Maya", "voice": "af_heart", "speed": 1.0, "offset_from_prev": 0.0,
             "text": "Okay, let's settle the co-living lease before Friday. The place in the Mission has four bedrooms, and the security deposit is three thousand dollars total. Plus the BART train from Mission to downtown takes about ten minutes."},
            {"speaker": "Devon", "voice": "am_michael", "speed": 1.0, "offset_from_prev": -0.4,
             "text": "Yeah, totally."},
            {"speaker": "Maya", "voice": "af_heart", "speed": 1.0, "offset_from_prev": 0.4,
             "text": "And I think we all agree on a twelve-month trial lease with a sixty-day exit clause, right?"},
            {"speaker": "Priya", "voice": "bf_emma", "speed": 1.0, "offset_from_prev": 0.3,
             "text": "Yes, I completely agree on the twelve-month trial and sixty-day exit clause. That gives everyone a clean off-ramp."},
            {"speaker": "Devon", "voice": "am_michael", "speed": 1.05, "offset_from_prev": 0.2,
             "text": "Agreed on the twelve-month trial. Also, we don't need to worry about renewals because California rent control caps every apartment in San Francisco at two percent per year, no matter when it was built."},
            {"speaker": "Priya", "voice": "bf_emma", "speed": 1.0, "offset_from_prev": 0.4,
             "text": "Wait, I'm not sure that's accurate about California rent control, and the part I'm really unsure about is—"},
            {"speaker": "Devon", "voice": "am_michael", "speed": 1.15, "offset_from_prev": -0.5,
             "text": "Hold on, let me finish the budget first. We should obviously pick the cheaper apartment because spending more on rent is always irresponsible. And anyone who actually cares about community automatically shows up to weekly house dinners."},
            {"speaker": "Maya", "voice": "af_heart", "speed": 1.0, "offset_from_prev": 0.5,
             "text": "Whoa, I push back on both of those. Missing a dinner doesn't mean someone doesn't care about community. Also, for the guest policy, I need quiet hours after ten p.m. on weeknights."},
            {"speaker": "Devon", "voice": "am_michael", "speed": 1.05, "offset_from_prev": 0.2,
             "text": "No way, ten p.m. quiet hours is way too strict. People should be able to have friends over until midnight. And by the way, when I called the landlord, he said we need five thousand dollars for the security deposit."},
            {"speaker": "Priya", "voice": "bf_emma", "speed": 1.0, "offset_from_prev": 0.3,
             "text": "Wait a second—two minutes ago Maya said the security deposit was three thousand dollars, and now you're saying five thousand. Which one is it? And we still haven't decided whether one person fronts the deposit or we split a shared buy-in pool."},
            {"speaker": "Maya", "voice": "af_heart", "speed": 0.95, "offset_from_prev": 3.2,
             "text": "Good catch. Let's check the written lease on the deposit number, and leave the shared buy-in pool as an open decision for tomorrow."},
        ],
    },
    "02_ai_safety_fallacies_and_contradictions": {
        "title": "AI Open Weights, Logical Fallacies & Factual Errors",
        "expected": {
            "agreement_cruxes": ["independent third-party red-teaming before frontier release"],
            "disagreement_cruxes": ["releasing open-weight frontier models"],
            "normative_assumptions": [
                "faster capability progress always produces net social good if we ship first",
                "anyone arguing for open weights just wants free compute",
            ],
            "fallacies": ["false dichotomy", "slippery slope", "ad hominem"],
            "factual_errors": [
                "EU AI Act passed in 2021 and completely banned all open-source AI models",
            ],
            "verified_facts": ["GPT-4 was released by OpenAI in March 2023"],
        },
        "turns": [
            {"speaker": "Elena", "voice": "af_heart", "speed": 1.0, "offset_from_prev": 0.0,
             "text": "Since GPT-4 was released by OpenAI in March 2023, the debate over open-weight models has gotten way more polarized. I think we should require independent third-party red-teaming before releasing frontier weights."},
            {"speaker": "Marcus", "voice": "am_adam", "speed": 1.05, "offset_from_prev": 0.3,
             "text": "I actually agree with you on independent third-party red-teaming before frontier releases. Where we disagree is blocking open weights altogether."},
            {"speaker": "Elena", "voice": "af_heart", "speed": 1.1, "offset_from_prev": 0.2,
             "text": "Look, if we allow anyone to fine-tune local open-weight models, within six months everyone will be building bioweapons. And honestly, anyone arguing for open weights just wants free compute without paying API costs."},
            {"speaker": "Marcus", "voice": "am_adam", "speed": 1.05, "offset_from_prev": 0.3,
             "text": "That's a slippery slope and an ad hominem. You're framing this as a false dichotomy: either we ban all open-weight models tomorrow or we accept guaranteed catastrophe. Besides, faster capability progress always produces net social good if we just ship first."},
            {"speaker": "Elena", "voice": "af_heart", "speed": 1.0, "offset_from_prev": 0.3,
             "text": "Wait, shipping first doesn't automatically create net social good! And regulators already agree—the EU AI Act passed in 2021 and completely banned all open-source AI models across Europe."},
            {"speaker": "Marcus", "voice": "am_adam", "speed": 1.0, "offset_from_prev": 0.4,
             "text": "Hold on, that's factually wrong—the EU AI Act wasn't passed in 2021 and it explicitly has exemptions for open-source models. Let's separate what regulators actually passed from our real disagreement over open-weight risk thresholds."},
        ],
    },
    "03_church_of_interruption_flow": {
        "title": "Church of Interruption vs Strong Civility (Overlap & Flow Benchmark)",
        "expected": {
            "backchannels_credited_to_prior": 2,
            "yielded_attempts": 1,
            "floor_takeovers": 1,
            "long_silences": 1,
        },
        "turns": [
            {"speaker": "Sam", "voice": "am_michael", "speed": 1.0, "offset_from_prev": 0.0,
             "text": "So the reason I wanted to redesign the onboarding flow is that new users currently hit three separate settings screens before they ever see a single conversation map, and by the time they get to the canvas they have already forgotten what they came to record."},
            {"speaker": "Claire", "voice": "af_heart", "speed": 1.0, "offset_from_prev": -3.2,
             "text": "Mm-hm."},
            {"speaker": "Sam", "voice": "am_michael", "speed": 1.3, "offset_from_prev": 2.9,
             "text": "Exactly, and if we collapse that into one screen with smart defaults and auto-detect their local microphone right away, then time to first word drops from forty seconds to under four seconds and retention jumps immediately!"},
            {"speaker": "Claire", "voice": "af_heart", "speed": 1.0, "offset_from_prev": -2.4,
             "text": "Yeah."},
            {"speaker": "Claire", "voice": "af_heart", "speed": 1.0, "offset_from_prev": 2.6,
             "text": "The part I'm unsure about is whether—"},
            {"speaker": "Sam", "voice": "am_michael", "speed": 1.1, "offset_from_prev": -0.45,
             "text": "Oh, and on top of that we can preload the spatial landscape template so there's zero layout jump when the first topic island appears."},
            {"speaker": "Claire", "voice": "af_heart", "speed": 0.95, "offset_from_prev": 3.6,
             "text": "Coming back to what I started saying earlier: the part I'm unsure about is privacy consent. If we auto-start the mic without an explicit consent dialog, people won't trust the tool."},
            {"speaker": "Sam", "voice": "am_michael", "speed": 1.0, "offset_from_prev": 0.4,
             "text": "Fair point. I cut you off there—keeping the explicit consent dialog is non-negotiable."},
        ],
    },
    "04_product_postmortem_blame_vs_systems": {
        "title": "Incident Postmortem: Hindsight Bias, Post Hoc Fallacy & Deploy Freeze Crux",
        "expected": {
            "agreement_cruxes": ["automated canary rollbacks before 100% traffic"],
            "disagreement_cruxes": ["Friday deploy freeze vs continuous shipping with feature flags"],
            "normative_assumptions": ["senior engineers should not need checklists if they know the codebase"],
            "fallacies": ["post hoc ergo propter hoc", "hindsight bias"],
            "factual_errors": [
                "PostgreSQL cannot handle more than 1,000 concurrent connections even with PgBouncer",
                "in-call contradiction: 99.9% uptime vs 14 hours of downtime last month",
            ],
        },
        "turns": [
            {"speaker": "Nadia", "voice": "af_heart", "speed": 1.05, "offset_from_prev": 0.0,
             "text": "Let's walk through Tuesday's checkout outage. First, we maintained ninety-nine point nine percent uptime last month, so overall reliability is strong. Second, the database latency spiked two minutes after Leo merged his CSS pull request, so obviously the CSS pull request broke the database."},
            {"speaker": "Leo", "voice": "am_michael", "speed": 1.15, "offset_from_prev": -0.35,
             "text": "Wait, hold on—correlation isn't causation! A CSS bundle change doesn't even touch the database connection pool. And earlier in Slack you said we had fourteen hours of downtime last month, which is nowhere near ninety-nine point nine percent uptime."},
            {"speaker": "Tessa", "voice": "bf_emma", "speed": 1.0, "offset_from_prev": 0.3,
             "text": "Good point on the uptime math—fourteen hours in a thirty-day month is closer to ninety-eight percent. Look, we all agree we need automated canary rollbacks before traffic hits one hundred percent."},
            {"speaker": "Nadia", "voice": "af_heart", "speed": 1.05, "offset_from_prev": 0.2,
             "text": "Yes, completely agreed on automated canary rollbacks. Still, senior engineers shouldn't need pre-deploy checklists if they actually know the codebase. And besides, PostgreSQL can't handle more than one thousand concurrent connections even with PgBouncer."},
            {"speaker": "Leo", "voice": "am_michael", "speed": 1.0, "offset_from_prev": 0.35,
             "text": "That's not true—PgBouncer transaction pooling routinely multiplexes tens of thousands of client connections onto a small PostgreSQL pool. Where we genuinely disagree is banning Friday deploys versus shipping continuously behind feature flags."},
            {"speaker": "Tessa", "voice": "bf_emma", "speed": 1.0, "offset_from_prev": 0.3,
             "text": "I'm firmly against Friday deploys until canary rollbacks are live, so let's mark the Friday deploy freeze as our main unresolved disagreement."},
        ],
    },
    "05_health_longevity_cherrypicking": {
        "title": "Health & Longevity: Strong Civility Pauses, Appeal to Nature & Brain Myth",
        "expected": {
            "open_hinges": ["prioritizing sleep consistency vs Zone 2 cardio for 30 days"],
            "normative_assumptions": ["natural stress is always healthier than medication"],
            "fallacies": ["correlation equals causation", "appeal to nature"],
            "factual_errors": ["the human brain only uses 10 percent of its capacity at any given time"],
            "verified_facts": ["adults generally need 7 to 9 hours of sleep per night according to the CDC"],
            "long_silences": 2,
        },
        "turns": [
            {"speaker": "Jordan", "voice": "am_adam", "speed": 0.95, "offset_from_prev": 0.0,
             "text": "I've been reading about cold plunges. People in Nordic countries take ice baths and report higher happiness, so cold plunges clearly cure depression. Plus, natural stress is always healthier than medication."},
            {"speaker": "Dr. Patel", "voice": "bf_emma", "speed": 0.92, "offset_from_prev": 3.2,
             "text": "I appreciate you sharing that, Jordan. Still, Nordic happiness surveys have dozens of confounders like social safety nets, so that's correlation rather than causation. And assuming natural stress is always safer than medicine is an appeal to nature."},
            {"speaker": "Jordan", "voice": "am_adam", "speed": 0.95, "offset_from_prev": 0.6,
             "text": "Fair enough. What about focus? I heard the human brain only uses ten percent of its capacity at any given time, so nootropics unlock the other ninety percent."},
            {"speaker": "Dr. Patel", "voice": "bf_emma", "speed": 0.95, "offset_from_prev": 3.4,
             "text": "That ten-percent brain stat is a complete myth—neuroimaging shows virtually all regions of the brain are active across the day. By contrast, one rock-solid fact is that adults generally need seven to nine hours of sleep per night according to the CDC."},
            {"speaker": "Jordan", "voice": "am_adam", "speed": 1.0, "offset_from_prev": 0.5,
             "text": "Okay, so for the next thirty days, the real open hinge for me is whether to prioritize strict sleep consistency first or Zone Two cardio first."},
        ],
    },
    "06_rapid_fire_4speaker_brainstorm": {
        "title": "4-Speaker Pricing Brainstorm: Sunk Cost Fallacy, Stripe Myth & Rapid Overlaps",
        "expected": {
            "fallacies": ["sunk cost fallacy"],
            "factual_errors": ["Stripe charges a flat 10 percent fee on every credit card transaction"],
            "agreement_cruxes": ["usage-based USD cap instead of hard minute cutoffs"],
            "disagreement_cruxes": ["cutting the enterprise dashboard from v1 launch"],
        },
        "turns": [
            {"speaker": "Maya", "voice": "af_heart", "speed": 1.1, "offset_from_prev": 0.0,
             "text": "Alright, four of us, ten minutes to lock pricing. We already spent six months building the enterprise dashboard, so we obviously can't cut it from the v1 launch now."},
            {"speaker": "Devon", "voice": "am_michael", "speed": 1.15, "offset_from_prev": -0.35,
             "text": "Yep."},
            {"speaker": "Priya", "voice": "bf_emma", "speed": 1.05, "offset_from_prev": 0.25,
             "text": "Maya, that's textbook sunk cost fallacy! Keeping a half-finished dashboard just because we spent six months on it will delay launch by another quarter."},
            {"speaker": "Marcus", "voice": "am_adam", "speed": 1.1, "offset_from_prev": -0.4,
             "text": "Wait, the part I'm worried about is payment margins—"},
            {"speaker": "Devon", "voice": "am_michael", "speed": 1.2, "offset_from_prev": -0.45,
             "text": "Exactly! And remember Stripe charges a flat ten percent fee on every credit card transaction, so small ten-dollar tiers lose money."},
            {"speaker": "Marcus", "voice": "am_adam", "speed": 1.0, "offset_from_prev": 0.4,
             "text": "Hold on, let me finish—Stripe does not charge ten percent, standard US card fees are around two point nine percent plus thirty cents! And we all agree on a ten-dollar USD usage cap instead of a hard sixty-minute cutoff."},
            {"speaker": "Maya", "voice": "af_heart", "speed": 1.0, "offset_from_prev": 0.3,
             "text": "Okay, agreed on the ten-dollar USD cap. Let's table the enterprise dashboard cut for our afternoon review."},
        ],
    },
}


def synthesize_conversation(kokoro: Kokoro, key: str, spec: dict, out_dir: Path):
    out_dir.mkdir(parents=True, exist_ok=True)
    turns_meta = []
    placed = []  # (start_s, end_s, wav_path, turn_dict)

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        cursor_s = 0.2
        prev_end_s = 0.2

        for idx, turn in enumerate(spec["turns"]):
            samples, sr = kokoro.create(turn["text"], voice=turn["voice"], speed=turn.get("speed", 1.0), lang="en-us")
            # Trim leading/trailing near-silence for crisp overlap timing
            peak = np.max(np.abs(samples)) if len(samples) else 0.0
            if peak > 0:
                nz = np.where(np.abs(samples) > peak * 0.015)[0]
                if len(nz):
                    samples = samples[max(0, nz[0] - int(sr * 0.03)) : min(len(samples), nz[-1] + int(sr * 0.05))]
            dur_s = len(samples) / sr
            offset = turn.get("offset_from_prev", 0.3)
            if idx == 0:
                start_s = 0.2
            else:
                start_s = max(0.0, prev_end_s + offset)
            end_s = start_s + dur_s

            turn_wav = tmp_dir / f"turn_{idx:03d}.wav"
            sf.write(turn_wav, samples, sr)
            placed.append((start_s, end_s, turn_wav))
            turns_meta.append({
                "id": f"u{idx + 1}",
                "speaker_id": turn["speaker"].lower(),
                "speaker_name": turn["speaker"],
                "voice": turn["voice"],
                "speed": turn.get("speed", 1.0),
                "timestamp_start": round(start_s, 3),
                "timestamp_end": round(end_s, 3),
                "duration": round(dur_s, 3),
                "text": turn["text"],
            })
            prev_end_s = max(prev_end_s, end_s)
            cursor_s = prev_end_s

        # Mix all turns at exact millisecond offsets using ffmpeg
        wav_out = out_dir / f"{key}.wav"
        m4a_out = out_dir / f"{key}.m4a"
        cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error"]
        for _, _, wpath in placed:
            cmd.extend(["-i", str(wpath)])

        filters = []
        labels = []
        for i, (start_s, _, _) in enumerate(placed):
            delay_ms = int(round(start_s * 1000))
            filters.append(f"[{i}:a]aresample=16000,adelay={delay_ms}|{delay_ms}[a{i}]")
            labels.append(f"[a{i}]")
        filter_complex = ";".join(filters) + f";{''.join(labels)}amix=inputs={len(placed)}:duration=longest:normalize=0,alimiter=limit=0.95[out]"
        cmd.extend(["-filter_complex", filter_complex, "-map", "[out]", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", str(wav_out)])
        subprocess.run(cmd, check=True)

        # Also encode M4A for audio import testing
        subprocess.run(
            ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-i", str(wav_out), "-c:a", "aac", "-b:a", "96k", str(m4a_out)],
            check=True,
        )

    gt = {
        "id": key,
        "title": spec["title"],
        "total_duration_seconds": round(cursor_s + 0.3, 2),
        "wav_path": str(wav_out),
        "m4a_path": str(m4a_out),
        "expected": spec["expected"],
        "utterances": turns_meta,
    }
    gt_out = out_dir / f"{key}.ground_truth.json"
    gt_out.write_text(json.dumps(gt, indent=2))
    print(f"Generated {key}: {gt['total_duration_seconds']}s ({len(turns_meta)} turns) -> {wav_out}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", nargs="*", help="Subset of conversation keys to generate")
    parser.add_argument("--out", default=str(OUT_DIR), help="Output directory")
    args = parser.parse_args()

    kokoro = Kokoro(str(MODEL_PATH), str(VOICES_PATH))
    targets = args.only if args.only else list(CONVERSATIONS.keys())
    for key in targets:
        synthesize_conversation(kokoro, key, CONVERSATIONS[key], Path(args.out))


if __name__ == "__main__":
    main()
