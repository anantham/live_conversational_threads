#!/usr/bin/env python3
"""Test indexed Sortformer activity against a disposable speech service.

Test intent: the first live upload can be pending, the next one completes
its original timestamps, and a final retry settles the tail exactly once.
Check model refusal, gap recovery, and independence of ASR and voice export.
Refuse browser and proxied Sortformer requests while preserving ordinary transcription.
Check exact sub-300 ms speaker-only tails and repeated final receipts.
With include_embeddings, each reply carries one 256-value WeSpeaker vector per speaker heard alone in that
upload, keyed by the Sortformer labels; the activity and text are the same as without the flag.
"""

import argparse
import math
from io import BytesIO
import json
from urllib.request import Request
from pathlib import Path
from urllib.parse import urlsplit
from uuid import uuid4
import wave

from check_diarization_profiles import CLIENT, post, wav_prefix


def check(endpoint, wav, unavailable):
    fields = [("diarize", "true"), ("live_slice", "true"), ("session_id", str(uuid4())),
              ("response_format", "verbose_json")]

    def sort(index, final=False):
        return fields + [("diarization_profile", "sortformer"), ("diarization_slice_index", str(index)),
                         ("diarization_final", str(final).lower())]

    status, standard = post(endpoint, wav, fields)
    assert status == 200 and standard["text"].strip() and standard["_diarized"]
    if unavailable:
        assert post(endpoint, wav, sort(0))[0] == 503
        assert post(endpoint, wav, [("response_format", "verbose_json")])[1]["text"] == standard["text"]
        print("Missing Sortformer was refused while Parakeet remained available.")
        return

    old_refusal = {"error": "Sortformer requires indexed live audio, a final flag and no embedding export"}
    for invalid in (sort(0)[:-1], sort(-1), sort(0) + [("diarization_slice_index", "1")],
                    sort(0) + [("include_voice_samples", "true")]):
        assert post(endpoint, wav, invalid) == (400, old_refusal)
        assert post(endpoint, wav, invalid + [("include_embeddings", "true")])[0] == 400

    # A stream may repeat earlier activity. Check the boundary on reads and writes.
    for headers in ({"Origin": "https://example.invalid"}, {"Forwarded": "for=192.0.2.1"},
                    {"X-Forwarded-For": "192.0.2.1"}, {"Host": "example.invalid"}):
        with CLIENT.open(Request(endpoint.split("/v1/")[0] + "/health", headers=headers), timeout=5) as r:
            health = json.load(r)
        assert "sortformer" not in health["diarization_profiles"] and not health["sortformer_enrollment"]
        assert post(endpoint, wav, sort(0), headers=headers)[0] == 403
    status, regular = post(endpoint, wav, fields, headers={"Origin": "https://example.invalid"})
    assert status == 200 and regular["text"] == standard["text"]
    print("Browser and forwarded requests cannot use Sortformer. Ordinary speech still works.")

    def submit(index, final=False):
        status, response = post(endpoint, wav, sort(index, final))
        assert status == 200 and response["text"] == standard["text"]
        assert response["_diarized"] and response["_session_tracked"]
        assert response["_diarization_model"] == "sortformer-v2.1-fast-coreml"
        assert response["_diarization_slice_index"] == index and response["_diarization_final"] is final
        assert response["speaker_embeddings"] is None and response["speaker_voice_samples"] is None
        assert response["_session_tracking_epoch"] != standard["_session_tracking_epoch"]
        return response

    def completed(response):
        return {entry["index"]: entry for entry in response["_diarization_completed_slices"]}

    first = submit(0)
    assert not completed(first)
    second = submit(1)
    assert set(completed(second)) == {0} and completed(second)[0]["intervals"]
    tail = submit(1, final=True)
    assert set(completed(tail)) == {0, 1} and completed(tail)[0] == completed(second)[0]
    assert completed(submit(1, final=True)) == completed(tail)
    assert first["_session_tracking_epoch"] == second["_session_tracking_epoch"] == tail["_session_tracking_epoch"]
    status, stale = post(endpoint, wav, sort(0))
    assert status == 200 and stale["text"] == standard["text"] and not stale["_diarized"]

    fields[2] = ("session_id", str(uuid4()))
    before_gap = submit(2)
    after_gap = submit(4)
    assert before_gap["_session_tracking_epoch"] != after_gap["_session_tracking_epoch"]
    recovered = submit(5, final=True)
    assert set(completed(recovered)) == {4, 5} and completed(recovered)[4]["intervals"]

    fields[2] = ("session_id", str(uuid4()))
    submit(0)
    status, response = post(endpoint, wav_prefix(wav, 20_000), sort(1, final=True))
    assert status == 200 and response["_diarized"] and response["_diarization_final"]
    assert set(completed(response)) == {0, 1} and completed(response)[1]["duration"] == 1.25

    only = [("diarization_only", "true")]
    for frames in (4000, 800, 1):
        fields[2] = ("session_id", str(uuid4()))
        status, first = post(endpoint, wav, sort(0) + only)
        assert status == 200 and first["_diarized"] and first["_session_tracking_epoch"]
        partial = wav_prefix(wav, frames)
        status, response = post(endpoint, partial, sort(1, final=True) + only)
        assert status == 200 and response["_diarized"] and response["_diarization_final"]
        assert response["text"] == "" and response["segments"] == [] and response["_text_engine"] == "not_requested"
        assert first["_session_tracking_epoch"] == response["_session_tracking_epoch"]
        activity = completed(response)
        assert set(activity) == {0, 1} and activity[1]["duration"] == frames / 16_000
        status, again = post(endpoint, partial, sort(1, final=True) + only)
        assert status == 200 and completed(again) == activity
    print("Speaker-only finalization preserved the exact short tail and the retry receipt.")

    voices = [("include_embeddings", "true")]
    for extra in ([], only):
        fields[2] = ("session_id", str(uuid4()))
        plain_id = str(uuid4())
        for index, final in ((0, False), (1, True)):
            status, response = post(endpoint, wav, sort(index, final) + extra + voices)
            plain_fields = [(k, plain_id if k == "session_id" else v) for k, v in sort(index, final) + extra]
            plain_status, plain = post(endpoint, wav, plain_fields)
            assert status == 200 and plain_status == 200 and plain["speaker_embeddings"] is None
            assert "speaker_embeddings_status" not in plain and response["speaker_embeddings_status"] == "ok"
            bundle = response["speaker_embeddings"]
            assert bundle["model_id"] == "wespeaker-256" and bundle["dimensions"] == 256
            assert bundle["speakers"] and set(bundle["speakers"]) == set(bundle["solo_seconds"])
            assert set(bundle["speakers"]) <= {"0", "1", "2", "3"}
            for speaker, vector in bundle["speakers"].items():
                assert len(vector) == 256 and all(math.isfinite(x) for x in vector) and any(vector)
                assert 1.0 <= bundle["solo_seconds"][speaker] <= 6.0
            added = {"speaker_embeddings", "speaker_embeddings_status"}
            volatile = {"speaker_embeddings", "_elapsed_seconds", "_session_tracking_epoch"}
            assert set(response) == set(plain) | added
            same = set(plain) - volatile
            assert all(response[k] == plain[k] for k in same), [k for k in same if response[k] != plain[k]]
    print("Voice vectors came with Sortformer activity, text and speaker-only replies, and changed nothing else.")
    print("Sortformer sealed earlier slices and the tail, kept retries stable, and recovered from a gap.")
    print("Parakeet text matched throughout. Four malformed requests and a stale slice were refused.")


def main():
    if not __debug__:
        raise SystemExit("This check is made of assert statements: run it without python -O.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--endpoint", required=True)
    parser.add_argument("--clip", required=True, type=Path)
    parser.add_argument("--unavailable", action="store_true")
    args = parser.parse_args()
    clean = urlsplit(args.endpoint)
    if (clean.scheme != "http" or clean.hostname != "127.0.0.1" or clean.port in (None, 5096)
            or clean.path != "/v1/audio/transcriptions" or clean.username is not None
            or clean.password is not None or clean.query or clean.fragment):
        parser.error("Use a disposable loopback transcriptions endpoint.")
    wav = args.clip.read_bytes()
    with wave.open(BytesIO(wav), "rb") as audio:
        if (audio.getnchannels(), audio.getsampwidth(), audio.getframerate(), audio.getnframes()) != (1, 2, 16000, 96000):
            parser.error("Use a voiced six-second 16 kHz mono PCM16 WAV.")
    check(args.endpoint, wav, args.unavailable)


if __name__ == "__main__":
    main()
