#!/usr/bin/env python3
"""Checks a loopback copy of the combined speech server against a stand-in for the second (Whisper) server.

Test intent:
- whatever an upload claims to be, the second server only ever receives a WAV this server converted itself
  (never the uploader's bytes), because that server runs ffmpeg without restrictions;
- a file that is an MP3 to macOS and an ffconcat script to ffmpeg is refused and nothing is forwarded;
- playlists and scripts are refused with and without live_slice, and no reply contains the other file's words;
- ordinary live slices (WebM/Opus, MP4/AAC, MP3, WAV, FLAC) still get their text from the second server;
- an upload macOS opens with no samples in it but ffmpeg can read (piped FLAC, Opus in MP4) is transcribed;
- ordinary uploads without live_slice are not forwarded at all;
- without ffmpeg a slice macOS can open uses Parakeet's text, says `not_converted`, and is not forwarded.
Only synthetic audio. Loopback only. Usage: check_forwarding.py <binary> <work dir>
"""
import http.server
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request

BINARY, WORK = sys.argv[1], sys.argv[2]
os.makedirs(WORK, exist_ok=True)
FORWARDED = []
LIVE_WORDS = "words from the second server"
MARK = {"purple", "elephant", "midnight"}


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class Second(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        body = self.rfile.read(int(self.headers["content-length"]))
        start = body.find(b"\r\n\r\n", body.find(b'name="file"')) + 4
        FORWARDED.append(body[start:start + 12])
        reply = json.dumps({"text": LIVE_WORDS, "segments": [{"start": 0.0, "end": 1.0, "text": LIVE_WORDS}]}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(reply)))
        self.end_headers()
        self.wfile.write(reply)

    def log_message(self, *args):
        pass


def run(*cmd):
    subprocess.run(cmd, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def path(name):
    return os.path.join(WORK, name)


def make():
    run("say", "-o", path("other.aiff"), "purple elephant seventeen walks at midnight")
    run("ffmpeg", "-nostdin", "-y", "-i", path("other.aiff"), "-c:a", "aac", path("other.m4a"))
    run("ffmpeg", "-nostdin", "-y", "-i", path("other.aiff"), "-ar", "16000", "-ac", "1", path("other.wav"))
    run("say", "-o", path("n.aiff"), "The garden meeting moved to Thursday morning.")
    for name, args in {"n.webm": ["-c:a", "libopus"], "n.m4a": ["-c:a", "aac"], "n.mp3": ["-c:a", "libmp3lame"],
                       "n.wav": ["-ar", "16000", "-ac", "1"], "n.flac": ["-c:a", "flac"],
                       "opus.mp4": ["-c:a", "libopus", "-strict", "-2"]}.items():
        run("ffmpeg", "-nostdin", "-y", "-i", path("n.aiff"), *args, path(name))
    run("ffmpeg", "-nostdin", "-y", "-i", path("n.aiff"), "-c:a", "pcm_s16le", "-ar", "16000", path("n.caf"))
    run("ffmpeg", "-nostdin", "-y", "-i", path("n.aiff"), "-c:a", "aac", path("n.aac"))
    with open(path("piped.flac"), "wb") as out:
        subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-i", path("n.aiff"), "-c:a", "flac", "-f", "flac", "pipe:1"],
                       check=True, stdout=out)
    frames = (b"\xff\xfb\x90\xc4" + b"\x55" * 413) * 200
    open(path("poly.mp3"), "wb").write(b"ffconcat version 1.0\nfile other.wav\n#" + frames)
    open(path("x.m3u8"), "w").write("#EXTM3U\n#EXT-X-TARGETDURATION:60\n#EXTINF:6.0,\n%s\n#EXT-X-ENDLIST\n" % path("other.m4a"))
    open(path("concat.webm"), "w").write("ffconcat version 1.0\nfile other.wav\n")


def post(port, file, name, **fields):
    boundary = "----check"
    parts = []
    for key, value in fields.items():
        parts.append(('--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n' % (boundary, key, value)).encode())
    parts.append(('--%s\r\nContent-Disposition: form-data; name="file"; filename="%s"\r\nContent-Type: application/octet-stream\r\n\r\n' % (boundary, name)).encode()
                 + open(path(file), "rb").read() + b"\r\n")
    body = b"".join(parts) + ("--%s--\r\n" % boundary).encode()
    request = urllib.request.Request("http://127.0.0.1:%d/v1/audio/transcriptions" % port, data=body, method="POST",
                                     headers={"Content-Type": "multipart/form-data; boundary=" + boundary})
    try:
        with urllib.request.urlopen(request, timeout=240) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, {"raw": raw.decode(errors="replace")}


RESULTS = []


def check(name, ok, detail):
    RESULTS.append(ok)
    print(("PASS  " if ok else "FAIL  ") + name + ": " + str(detail)[:230], flush=True)


def leaks(body):
    return bool(MARK & set(re.findall(r"[a-z]+", json.dumps(body).lower())))


def start_copy(copy, second_port, prefix=()):
    """Start the copy on a free port and wait until it is healthy; returns (process, port, /health reply)."""
    port = free_port()
    env = dict(os.environ, FLUIDAUDIO_STT_PORT=str(port), FLUIDAUDIO_STT_BIND_ADDRESS="127.0.0.1",
               FLUIDAUDIO_STT_LIVE_TEXT_URL="http://127.0.0.1:%d/v1/audio/transcriptions" % second_port)
    proc = subprocess.Popen([*prefix, copy], env=env, stderr=open(path("copy.log"), "w"))
    for _ in range(600):
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d/health" % port, timeout=3) as r:
                health = json.loads(r.read())
            if health.get("status") == "healthy" and health.get("engine") == "fluidaudio-parakeet":
                return proc, port, health
        except Exception:
            pass
        if proc.poll() is not None:
            sys.exit("copy exited: " + open(path("copy.log")).read()[-400:])
        time.sleep(1)
    proc.kill()
    sys.exit("copy never became healthy")


def stop_copy(proc):
    proc.terminate()
    try:
        proc.wait(15)
    except subprocess.TimeoutExpired:
        proc.kill()


def main():
    make()
    second_port = free_port()
    server = http.server.ThreadingHTTPServer(("127.0.0.1", second_port), Second)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    copy = path("stt-combo-copy")
    shutil.copy2(BINARY, copy)
    proc, port, health = start_copy(copy, second_port)
    try:
        print("copy healthy on", port, {k: health.get(k) for k in ("live_text", "transcoder", "diarization")})

        for file, name in [("poly.mp3", "x.mp3"), ("x.m3u8", "x.m3u8"), ("concat.webm", "slice-1.webm")]:
            for live in ("true", None):
                FORWARDED.clear()
                status, body = post(port, file, name, **({"live_slice": live} if live else {}))
                ok = not leaks(body) and not FORWARDED and (status == 415 or (file == "poly.mp3" and not live and status >= 400))
                check(f"{file} live_slice={live} refused, nothing forwarded", ok, f"HTTP {status} forwarded={FORWARDED[:1]} {body.get('error')}")

        for file in ("n.webm", "n.m4a", "n.mp3", "n.wav", "n.flac", "piped.flac", "opus.mp4", "n.aiff", "n.caf", "n.aac"):
            FORWARDED.clear()
            status, body = post(port, file, file, live_slice="true")
            ok = status == 200 and body.get("text") == LIVE_WORDS and len(FORWARDED) == 1 and FORWARDED[0][:4] == b"RIFF" and FORWARDED[0][8:12] == b"WAVE"
            check(f"{file} live slice: text from the second server, which got a WAV", ok,
                  f"HTTP {status} forwarded={FORWARDED[:1]} fallback={body.get('_text_fallback')} {body.get('error') or ''}")
            FORWARDED.clear()
            status, body = post(port, file, file)
            words = set(re.findall(r"[a-z]+", str(body.get("text", "")).lower()))
            check(f"{file} ordinary upload: transcribed here, not forwarded", status == 200 and bool({"garden", "thursday"} & words) and not FORWARDED,
                  f"HTTP {status} engine={body.get('_text_engine')} {body.get('error') or ''}")
    finally:
        stop_copy(proc)

    hidden = "(version 1)(allow default)" + "".join(
        '(deny file-read* process-exec (literal "%s"))' % p for base in ("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin")
        for p in {base + "/ffmpeg", os.path.realpath(base + "/ffmpeg")})
    proc, port, health = start_copy(copy, second_port, ("/usr/bin/sandbox-exec", "-p", hidden))
    try:
        check("without ffmpeg: /health says so (or the next check proves nothing)", health.get("transcoder") == "unavailable", health.get("transcoder"))
        FORWARDED.clear()
        status, body = post(port, "n.wav", "n.wav", live_slice="true")
        words = set(re.findall(r"[a-z]+", str(body.get("text", "")).lower()))
        check("without ffmpeg: a WAV slice keeps Parakeet's words and says not_converted",
              status == 200 and bool({"garden", "thursday"} & words) and body.get("_text_fallback") == "not_converted" and not FORWARDED,
              f"HTTP {status} fallback={body.get('_text_fallback')} forwarded={FORWARDED[:1]}")
    finally:
        stop_copy(proc)
        server.shutdown()
    print(f"{sum(RESULTS)} passed, {len(RESULTS) - sum(RESULTS)} failed")
    sys.exit(0 if all(RESULTS) and RESULTS else 1)


main()
