#!/usr/bin/env python3
"""Exercise the real loopback service with a six-second voiced WAV.

Test intent:
- The existing live request and Short turns both run, report the used cutoff,
  and preserve text. Alternate profiles for one session keep distinct tracker epochs.
- Short turns produces a sub-second interval on the supplied reviewed fixture.
- Timed ASR pieces require an explicit request and preserve the same words.
- The speaker-only request keeps the tracked timeline below Parakeet's minimum input and refuses incompatible exports.
- Unknown profiles and requests without tracked live diarization are refused
  before inference. The experimental profile never enters voice enrollment.
"""
import argparse
from io import BytesIO
import json
import math
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener
from uuid import uuid4
import wave


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


CLIENT = build_opener(ProxyHandler({}), NoRedirect())


def post(endpoint: str, wav: bytes, fields: list[tuple[str, str]], *, headers=None) -> tuple[int, dict]:
    boundary = uuid4().hex
    parts = [
        f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
        for key, value in fields
    ]
    parts.append(
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="fixture.wav"\r\n'
        'Content-Type: audio/wav\r\n\r\n'.encode() + wav + f"\r\n--{boundary}--\r\n".encode()
    )
    request = Request(endpoint, b"".join(parts),
                      {"Content-Type": f"multipart/form-data; boundary={boundary}", **(headers or {})})
    try:
        with CLIENT.open(request, timeout=20) as response:
            return response.status, json.load(response)
    except HTTPError as error:
        with error:
            return error.code, json.load(error)


def wav_prefix(wav: bytes, frames: int) -> bytes:
    with wave.open(BytesIO(wav), "rb") as source:
        params, pcm = source.getparams(), source.readframes(frames)
    prefix = BytesIO()
    with wave.open(prefix, "wb") as target:
        target.setparams(params)
        target.writeframes(pcm)
    return prefix.getvalue()


def check(endpoint: str, wav: bytes) -> None:
    live = [("diarize", "true"), ("live_slice", "true"), ("session_id", str(uuid4())),
            ("response_format", "verbose_json")]
    short = [("diarization_profile", "short_turns")]
    prior = None
    epochs = {}
    for profile, options, duration in (("standard", [], 1.0), ("short_turns", short, 0.35)) * 2:
        status, payload = post(endpoint, wav, live + options)
        if status != 200 or not payload.get("text", "").strip():
            raise AssertionError(f"{profile}: expected a successful real-speech response")
        if (payload.get("_diarized") is not True or payload.get("_session_tracked") is not True or
                not isinstance(payload.get("diarization"), list) or not payload["diarization"] or
                payload.get("_diarization_profile") != profile or
                not math.isclose(payload.get("_diarization_min_segment_seconds", -1), duration, abs_tol=1e-6)):
            raise AssertionError(f"{profile}: incomplete or incorrect diarization receipt")
        if "_text_timed_pieces" in payload:
            raise AssertionError(f"{profile}: default request included unsolicited ASR timings")
        if payload.get("speaker_voice_samples") is not None:
            raise AssertionError(f"{profile}: ordinary recording included unsolicited voice samples")
        epoch = payload.get("_session_tracking_epoch")
        if not epoch or epochs.setdefault(profile, epoch) != epoch:
            raise AssertionError(f"{profile}: tracker epoch changed within an unchanged session")
        if prior is None:
            prior = payload["text"]
        elif prior != payload["text"]:
            raise AssertionError("Changing the diarization profile changed the ASR text")
        shortest = min(row["end"] - row["start"] for row in payload["diarization"])
        if (profile == "standard" and shortest < 0.999) or (profile == "short_turns" and shortest >= 0.999):
            raise AssertionError(f"{profile}: fixture did not exercise the expected minimum segment")
    if epochs["standard"] == epochs["short_turns"]:
        raise AssertionError("The experimental profile shared the baseline tracker epoch")
    print("Standard and Short turns preserve ASR text and retain separate verified tracker epochs.")

    status, timed = post(endpoint, wav, live + [("include_token_timings", "true")])
    pieces = timed.get("_text_timed_pieces")
    if (status != 200 or timed.get("text") != prior or not isinstance(pieces, list) or not pieces or
            not all(isinstance(row.get("text"), str) and math.isfinite(row["start"]) and
                    math.isfinite(row["end"]) and 0 <= row["start"] <= row["end"] for row in pieces)):
        raise AssertionError("The optional request did not return timed ASR pieces for the same recognized words")
    print("ASR token timings are opt-in and preserve the recognized text.")

    only = [("diarization_only", "true")]
    for profile, options in (("standard", []), ("short_turns", short)):
        for frames in (4000, 800, 1):
            status, payload = post(endpoint, wav_prefix(wav, frames), live + options + only)
            if (status != 200 or payload.get("_diarized") is not True or "diarization" not in payload or
                    payload.get("_session_tracking_epoch") != epochs[profile] or
                    payload.get("_text_engine") != "not_requested" or payload.get("text") != "" or
                    payload.get("segments") != []):
                raise AssertionError(f"{profile}: no usable speaker-only result for {frames} samples")
    for extra in (("include_token_timings", "true"), ("include_embeddings", "true"),
                  ("include_voice_samples", "true"), ("diarization_only", "true")):
        if post(endpoint, wav, live + only + [extra])[0] != 400:
            raise AssertionError(f"Speaker-only accepted incompatible field {extra[0]}")
    print("Standard and Short turns answered below the ASR minimum and refused text and voice exports.")

    for invalid in (
        live + [("diarization_profile", "unknown")],
        live + short + [("diarization_profile", "standard")],
        [item for item in live if item[0] != "session_id"] + short,
        [item for item in live if item[0] != "live_slice"] + short,
        [item for item in live if item[0] != "diarize"] + short,
        live + short + [("include_voice_samples", "true")],
    ):
        status, _ = post(endpoint, wav, invalid)
        if status != 400:
            raise AssertionError(f"Expected HTTP 400 for incompatible profile fields, received {status}")

    status, payload = post(endpoint, wav, [("response_format", "verbose_json")])
    if status != 200 or not payload.get("text", "").strip() or payload.get("_diarization_profile") is not None:
        raise AssertionError("Plain transcription did not retain its original contract")
    print("Six incompatible profile requests were refused. Plain transcription still returned text.")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--endpoint", required=True)
    parser.add_argument("--clip", type=Path, required=True)
    args = parser.parse_args()
    endpoint = urlsplit(args.endpoint)
    if (endpoint.scheme != "http" or endpoint.hostname != "127.0.0.1" or
            endpoint.path != "/v1/audio/transcriptions" or endpoint.port == 5096 or
            endpoint.username is not None or endpoint.password is not None or endpoint.query or endpoint.fragment):
        parser.error("Point this test at a disposable loopback transcriptions endpoint")
    wav = args.clip.read_bytes()
    with wave.open(BytesIO(wav), "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getnframes()) != (1, 2, 16000, 96000):
            parser.error("Use a six-second 16 kHz mono PCM16 WAV with both a short and a long turn")
    check(args.endpoint, wav)


if __name__ == "__main__":
    main()
