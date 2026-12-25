#!/usr/bin/env python3
"""Behaviour check for per-caller usage records in fluidaudio-stt (macOS, needs the local models).

Test intent:
- Every request except GET /health writes exactly one JSON line to
  $M5_USAGE_LOG_DIR/fluidaudio-stt.jsonl with the caller IP, its X-Client name (or
  "unknown"), route, status, duration, model and, once decoded, the audio length.
- Each line carries the process footprint (MB) before and after the request.
- Refusals are counted too (a request with no file is a 400 line).
- X-Forwarded-For is recorded for loopback peers (Tailscale Serve), first hop only.
- Nothing from the body reaches the line: not the upload name, not the transcript.

It starts a scratch copy of the built binary on a loopback port with a private log
directory, so the installed service and its log are not touched. Run after `swift build`:

    python3 scripts/check_usage_log.py [--binary PATH]
"""
import argparse, io, json, math, os, pathlib, struct, subprocess, sys, tempfile, time, urllib.error, urllib.request, wave


def wav_bytes(seconds=1.5, sr=16000):
    frames = b"".join(struct.pack("<h", int(6000 * math.sin(2 * math.pi * 220 * i / sr))) for i in range(int(seconds * sr)))
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr); w.writeframes(frames)
    return out.getvalue()


def post(port, headers, file_name=None, body=None):
    boundary = "usageb0undary"
    parts = b""
    if file_name:
        parts += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{file_name}\"\r\n"
                  "Content-Type: audio/wav\r\n\r\n").encode() + body + b"\r\n"
    parts += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\nen\r\n--{boundary}--\r\n").encode()
    req = urllib.request.Request(f"http://127.0.0.1:{port}/v1/audio/transcriptions", data=parts, method="POST",
                                 headers={"Content-Type": f"multipart/form-data; boundary={boundary}", **headers})
    try:
        with urllib.request.urlopen(req, timeout=120) as reply:
            return reply.status, reply.read()
    except urllib.error.HTTPError as err:
        return err.code, err.read()


def main():
    parser = argparse.ArgumentParser()
    here = pathlib.Path(__file__).resolve().parent.parent
    parser.add_argument("--binary", default=str(here / ".build/release/fluidaudio-stt"))
    parser.add_argument("--port", type=int, default=5196)
    args = parser.parse_args()
    logdir = pathlib.Path(tempfile.mkdtemp(prefix="fa-usage-check-"))
    env = dict(os.environ, FLUIDAUDIO_STT_PORT=str(args.port), FLUIDAUDIO_STT_BIND_ADDRESS="127.0.0.1",
               M5_USAGE_LOG_DIR=str(logdir))
    env.pop("FLUIDAUDIO_STT_LIVE_TEXT_URL", None)
    env.pop("M5_USAGE_LOG", None)
    server_log = open(logdir / "server.log", "wb")
    proc = subprocess.Popen([args.binary], env=env, stdout=server_log, stderr=server_log)
    failures = []
    try:
        deadline = time.time() + 180
        while True:
            if proc.poll() is not None:
                raise SystemExit(f"server exited {proc.returncode}; see {logdir}/server.log")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{args.port}/health", timeout=2) as r:
                    if json.load(r).get("status") == "healthy":
                        break
            except Exception:
                pass
            if time.time() > deadline:
                raise SystemExit("server never became healthy")
            time.sleep(1)
        usage = logdir / "fluidaudio-stt.jsonl"
        before = usage.read_text().splitlines() if usage.exists() else []
        if before:
            failures.append(f"health probes wrote {len(before)} usage line(s)")

        status, _ = post(args.port, {"X-Client": "check/no-file"})
        status2, body2 = post(args.port, {"X-Client": "check/real", "X-Request-ID": "chk-1"},
                              "private-upload-name.wav", wav_bytes())
        status3, _ = post(args.port, {"X-Forwarded-For": "100.64.0.7, 10.0.0.1"}, "x.wav", wav_bytes(0.5))
        time.sleep(0.5)
        lines = [json.loads(l) for l in usage.read_text().splitlines()]
        if len(lines) != 3:
            failures.append(f"expected 3 usage lines, got {len(lines)}: {lines}")
        by = {l["client"]: l for l in lines}
        nofile, real, unknown = by.get("check/no-file"), by.get("check/real"), by.get("unknown")
        if not nofile or nofile["status"] != 400 or status != 400:
            failures.append(f"no-file request: http {status}, line {nofile}")
        if not real or real["status"] != status2 or status2 != 200:
            failures.append(f"real request: http {status2}, line {real}")
        else:
            for key, want in (("caller_ip", "127.0.0.1"), ("route", "/v1/audio/transcriptions"), ("method", "POST"),
                              ("request_id", "chk-1"), ("service", "fluidaudio-stt"), ("model", "parakeet-tdt-0.6b-v3")):
                if real.get(key) != want:
                    failures.append(f"real line {key}={real.get(key)!r}, want {want!r}")
            if real.get("audio_seconds") != 1.5:
                failures.append(f"audio_seconds {real.get('audio_seconds')}")
            for key in ("footprint_mb_before", "footprint_mb_after"):
                if not isinstance(real.get(key), int) or not 1 <= real[key] < 20000:
                    failures.append(f"{key}={real.get(key)!r} is not a plausible footprint in MB")
            if not isinstance(real.get("duration_ms"), int) or not str(real.get("ts", "")).endswith("Z"):
                failures.append(f"duration/ts malformed: {real}")
        if not unknown or unknown.get("forwarded_for") != "100.64.0.7" or status3 != 200:
            failures.append(f"forwarded/unknown line: http {status3}, {unknown}")
        raw = usage.read_text()
        if "\\/" in raw:
            failures.append("slashes are escaped in the usage log")
        text = json.loads(body2).get("text", "") if status2 == 200 else ""
        if "private-upload-name" in raw or (text and text in raw):
            failures.append("body content reached the usage log")
    finally:
        proc.terminate()
        proc.wait(timeout=10)
    if failures:
        print("FAIL\n  " + "\n  ".join(failures))
        sys.exit(1)
    print(f"ok: usage lines as expected ({logdir})")


if __name__ == "__main__":
    main()
