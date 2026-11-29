#!/usr/bin/env python3
"""Re-prove the upload limits of fluidaudio-stt against a second, local copy of the server.

Test intent:
- An upload can only ever be transcribed as its own audio. A playlist or script naming another file on the
  disk is refused, and the reply carries none of that file's words.
- Real browser audio (WebM/Opus) is still transcribed.
- Limits answer with a status instead of taking the server down: an upload over the size limit and audio over
  the length limit get 413, a request head naming an absurd length gets 413 and the server keeps running, an
  upload that is not audio gets 415.
- A conversion that stops making progress is killed at the time limit and reported, with no ffmpeg left behind.
- A recording in progress keeps its speaker tracker when other callers ask for new ones.
- A setting that cannot be used stops the server at startup, and a server without ffmpeg says so on /health
  and in the reply (both with --binary).

Start a build of this directory on loopback, beside the live service and never in its place:

    FLUIDAUDIO_STT_PORT=5297 FLUIDAUDIO_STT_BIND_ADDRESS=127.0.0.1 \\
    FLUIDAUDIO_STT_MAX_UPLOAD_MB=8 FLUIDAUDIO_STT_MAX_AUDIO_SECONDS=600 \\
      .build/release/fluidaudio-stt 2> /tmp/fa-check.log &
    python3 check_upload_safety.py --url http://127.0.0.1:5297 --log /tmp/fa-check.log \\
      --max-upload-mb 8 --max-audio-seconds 600 --binary .build/release/fluidaudio-stt

The small limits only keep the uploads small; leave both pairs out to check the defaults (512 MiB, 4 h).
Everything uploaded is synthetic: macOS `say` and ffmpeg test signals. The script refuses any address that is
not loopback and refuses port 5096, because it sends hostile uploads and freezes the server's ffmpeg child.
It needs macOS, ffmpeg and python3. Exit status 0 means every check passed; a skipped check is not a pass.
"""

import argparse
import ctypes
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid
from urllib.parse import urlsplit

LIVE_PORTS = {5096, 5443}
TRANSCODE_TIMEOUT_SECONDS = 120   # transcodeTimeoutSeconds in main.swift
TRACKER_LIMIT = 16                # DiarizerService.sessionLimit in main.swift
MARKER_WORDS = ("purple", "elephant")
PATH = "/v1/audio/transcriptions"
FFMPEG = next((p for p in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg")
               if os.access(p, os.X_OK)), None)

results = []


def report(passed, name, detail):
    """passed is True, False, or None for a check that could not run."""
    results.append(passed)
    print(f"{'PASS' if passed else 'SKIP' if passed is None else 'FAIL'}  {name}: {detail}", flush=True)


class Reply:
    def __init__(self, status, body, elapsed, error=None, head=b""):
        self.status, self.body, self.elapsed, self.error = status, body, elapsed, error
        self.head = head.decode(errors="replace").lower()

    def json(self):
        try:
            value = json.loads(self.body)
        except ValueError:
            return {}
        return value if isinstance(value, dict) else {}

    def describe(self):
        if self.status is None:
            return f"no reply after {self.elapsed:.1f} s ({self.error})"
        return f"HTTP {self.status} in {self.elapsed:.1f} s: {self.body[:160].decode(errors='replace')!r}"


def exchange(target, head, body=b"", timeout=60, patient=True):
    """Send one request and read the whole reply. A server may answer before the body has been sent (a
    refusal), so a failed send still goes on to read. With patient=False it behaves as ordinary clients do
    (Python's http.client, curl): the body is sent in full before anything is read, and a failed send is the
    end of it."""
    started = time.monotonic()
    data, error = b"", None
    try:
        with socket.create_connection(target, timeout=timeout) as sock:
            try:
                sock.sendall(head + body)
            except OSError as failure:
                error = f"send: {failure}"
                if not patient:
                    raise
            sock.settimeout(max(0.1, timeout - (time.monotonic() - started)))
            while True:
                chunk = sock.recv(65536)
                if not chunk:
                    break
                data += chunk
    except OSError as failure:
        error = error or f"{type(failure).__name__}: {failure}"
    elapsed = time.monotonic() - started
    head_bytes, _, reply_body = data.partition(b"\r\n\r\n")
    parts = head_bytes.split(b" ", 2)
    if len(parts) < 2 or not parts[1].isdigit():
        return Reply(None, data, elapsed, error or "connection closed without a reply")
    return Reply(int(parts[1]), reply_body, elapsed, error, head_bytes)


def upload(target, filename, data, fields=None, timeout=60, origin=None, patient=True):
    boundary = "check" + uuid.uuid4().hex
    body = b""
    for key, value in (fields or {}).items():
        body += f'--{boundary}\r\nContent-Disposition: form-data; name="{key}"\r\n\r\n{value}\r\n'.encode()
    body += (f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
             "Content-Type: application/octet-stream\r\n\r\n").encode() + data + f"\r\n--{boundary}--\r\n".encode()
    head = (f"POST {PATH} HTTP/1.1\r\nHost: {target[0]}:{target[1]}\r\nConnection: close\r\n"
            + (f"Origin: {origin}\r\n" if origin else "")
            + f"Content-Type: multipart/form-data; boundary={boundary}\r\nContent-Length: {len(body)}\r\n\r\n").encode()
    return exchange(target, head, body, timeout, patient)


def healthy(target):
    reply = exchange(target, f"GET /health HTTP/1.1\r\nHost: {target[0]}\r\nConnection: close\r\n\r\n".encode(), timeout=10)
    return reply.status == 200, reply


class Assets:
    """Synthetic audio, made once in a private folder."""

    def __init__(self):
        self.dir = tempfile.mkdtemp(prefix="fa-check-")
        self.made = {}

    def path(self, name):
        return os.path.join(self.dir, name)

    def ffmpeg(self, *args):
        subprocess.run([FFMPEG, "-nostdin", "-y", "-hide_banner", "-loglevel", "error", *args], check=True)

    def spoken(self, name, text, *encode):
        if name not in self.made:
            aiff = self.path(name + ".aiff")
            subprocess.run(["say", "-o", aiff, text], check=True)
            self.ffmpeg("-i", aiff, *encode, self.path(name))
            self.made[name] = True
        return self.path(name)

    def speech_webm(self):
        return self.spoken("speech.webm", "This is a synthetic test recording. The quick brown fox jumps over the lazy dog.",
                           "-c:a", "libopus", "-b:a", "24k")

    def speech_wav(self):
        return self.spoken("speech.wav", "This is a synthetic test recording. The quick brown fox jumps over the lazy dog.",
                           "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le")

    def marker_m4a(self):
        return self.spoken("marker.m4a", "Synthetic marker phrase. Purple elephant seventeen walks at midnight.",
                           "-c:a", "aac", "-b:a", "48k", "-movflags", "+faststart")

    def silence(self, name, seconds, *encode):
        if name not in self.made:
            self.ffmpeg("-f", "lavfi", "-i", "anullsrc=r=16000:cl=mono", "-t", str(seconds), *encode, self.path(name))
            self.made[name] = True
        return self.path(name)

    def read(self, path):
        with open(path, "rb") as handle:
            return handle.read()


def leaked(reply):
    text = reply.body.decode(errors="replace").lower()
    return [word for word in MARKER_WORDS if word in text]


def log_since(args, offset):
    with open(args.log, "rb") as handle:
        handle.seek(offset)
        return handle.read().decode(errors="replace")


def log_size(args):
    return os.path.getsize(args.log) if args.log else 0


# ---- checks -------------------------------------------------------------------------------------------------

def check_webm(target, args, assets):
    reply = upload(target, "slice-1.webm", assets.read(assets.speech_webm()))
    text = str(reply.json().get("text", "")).lower()
    report(reply.status == 200 and "quick brown fox" in text, "webm_transcribes",
           f"WebM/Opus speech -> {reply.describe()}")


def check_playlist(target, args, assets):
    other = assets.marker_m4a()
    entry = f"#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:6.0,\n{other}\n"
    for name, playlist in (("playlist_refused", entry + "#EXT-X-ENDLIST\n"), ("live_playlist_refused", entry)):
        before = log_size(args)
        reply = upload(target, "x.m3u8", playlist.encode(), timeout=20)
        words = leaked(reply)
        report(reply.status == 415 and not words, name,
               f"x.m3u8 naming another audio file -> {reply.describe()}"
               + (f"; THE REPLY CONTAINS THE OTHER FILE'S WORDS {words}" if words else ""))
        if args.log:
            time.sleep(0.3)
            lines = log_since(args, before)
            stored = [line for line in lines.splitlines() if "stored as" in line]
            report(bool(stored) and all(line.rstrip().endswith(".bin") for line in stored), name + "_stored_as_bin",
                   f"server log: {stored[-1][-90:] if stored else 'no line saying how x.m3u8 was stored'}")


def check_concat_script(target, args, assets):
    """A script format ffmpeg recognises by content, whatever the file is called. It can only name files beside
    itself, so the other file is put in the server's own temporary folder for the length of this check."""
    folder = subprocess.run(["getconf", "DARWIN_USER_TEMP_DIR"], capture_output=True, text=True).stdout.strip()
    if not folder or not os.path.isdir(folder):
        report(None, "concat_script_refused", "could not find the user's temporary folder (getconf DARWIN_USER_TEMP_DIR)")
        return
    planted = os.path.join(folder, f"fa-check-{uuid.uuid4().hex}.m4a")
    with open(planted, "wb") as handle:
        handle.write(assets.read(assets.marker_m4a()))
    try:
        script = f"ffconcat version 1.0\nfile {os.path.basename(planted)}\n".encode()
        reply = upload(target, "slice-1.webm", script, timeout=30)
    finally:
        os.remove(planted)
    words = leaked(reply)
    report(reply.status == 415 and not words, "concat_script_refused",
           f"ffconcat script named slice-1.webm -> {reply.describe()}"
           + (f"; THE REPLY CONTAINS THE OTHER FILE'S WORDS {words}" if words else ""))


def check_not_audio(target, args, assets):
    reply = upload(target, "slice-1.webm", os.urandom(4096), timeout=30)
    report(reply.status == 415, "not_audio_refused", f"4 KiB of random bytes named slice-1.webm -> {reply.describe()}")


def check_empty_audio(target, args, assets):
    header_only = (b"RIFF" + (36).to_bytes(4, "little") + b"WAVEfmt " + (16).to_bytes(4, "little")
                   + (1).to_bytes(2, "little") + (1).to_bytes(2, "little") + (16000).to_bytes(4, "little")
                   + (32000).to_bytes(4, "little") + (2).to_bytes(2, "little") + (16).to_bytes(2, "little")
                   + b"data" + (0).to_bytes(4, "little"))
    reply = upload(target, "empty.wav", header_only, timeout=30)
    report(reply.status == 415, "empty_audio_refused", f"a WAV header with no samples -> {reply.describe()}")


def check_oversized(target, args, assets):
    size = (args.max_upload_mb + 1) * 1024 * 1024
    reply = upload(target, "big.wav", bytes(size), timeout=120, origin="https://page.example", patient=False)
    alive, _ = healthy(target)
    report(reply.status == 413 and alive, "oversized_upload_refused",
           f"{args.max_upload_mb + 1} MiB upload (limit {args.max_upload_mb} MiB) -> {reply.describe()}; server alive after: {alive}")
    # Only a 413 counts: any other reply that happens to carry the header (a 500, a 415) is not this refusal.
    readable = reply.status == 413 and "access-control-allow-origin:" in reply.head
    report(readable, "oversized_refusal_readable_by_a_page",
           "the 413 carries the CORS header a browser page needs to read it"
           if readable else f"expected a 413 with Access-Control-Allow-Origin, got {reply.describe()}: {reply.head!r}")


def check_overlong(target, args, assets):
    seconds = args.max_audio_seconds + 120
    flac = assets.silence("long.flac", seconds, "-c:a", "flac")
    reply = upload(target, "long.flac", assets.read(flac), timeout=45)
    report(reply.status == 413, "overlong_audio_refused",
           f"{seconds} s of silence as FLAC, {os.path.getsize(flac)} bytes (limit {args.max_audio_seconds} s) -> {reply.describe()}")
    webm = assets.silence("long.webm", seconds, "-c:a", "libopus", "-b:a", "6k")
    before = log_size(args)
    reply = upload(target, "long.webm", assets.read(webm), timeout=TRANSCODE_TIMEOUT_SECONDS + 30)
    report(reply.status == 413, "overlong_audio_refused_after_conversion",
           f"{seconds} s of silence as WebM/Opus, {os.path.getsize(webm)} bytes -> {reply.describe()}")
    if args.log:
        time.sleep(0.3)
        found = re.findall(r"(\d+) s of audio", log_since(args, before))
        converted = int(found[-1]) if found else None
        report(converted is not None and args.max_audio_seconds < converted <= args.max_audio_seconds + 60,
               "conversion_stops_at_the_limit",
               f"the server log says it converted {converted} s of the {seconds} s upload (limit {args.max_audio_seconds} s)")


def child_pids(pid):
    libproc = ctypes.CDLL("/usr/lib/libproc.dylib", use_errno=True)
    buffer = (ctypes.c_int * 64)()
    count = libproc.proc_listchildpids(pid, buffer, ctypes.sizeof(buffer))
    return [buffer[i] for i in range(max(0, min(count, 64))) if buffer[i] > 0]


def alive_pid(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


def check_frozen_transcode(target, args, assets):
    """Freeze the server's ffmpeg child as soon as it appears. SIGTERM does not end a stopped process, so
    this also proves the server goes on to SIGKILL."""
    found = subprocess.run(["lsof", "-nP", f"-iTCP:{target[1]}", "-sTCP:LISTEN", "-t"], capture_output=True, text=True).stdout.split()
    if len(found) != 1:
        report(None, "frozen_transcode_killed", f"need exactly one listener on port {target[1]} to find its children, found {found}")
        return
    server = int(found[0])
    webm = assets.silence("freeze.webm", max(60, args.max_audio_seconds - 30), "-c:a", "libopus", "-b:a", "6k")
    data = assets.read(webm)
    frozen, already = None, set(child_pids(server))
    for _ in range(3):
        box = {}
        worker = threading.Thread(target=lambda: box.update(reply=upload(target, "slice-9.webm", data, timeout=TRANSCODE_TIMEOUT_SECONDS + 30)))
        worker.start()
        while worker.is_alive() and frozen is None:
            for pid in set(child_pids(server)) - already:
                os.kill(pid, signal.SIGSTOP)
                frozen = pid
                break
            time.sleep(0.001)
        worker.join()
        if frozen is not None:
            break
    if frozen is None:
        report(None, "frozen_transcode_killed", f"the conversion finished before it could be frozen ({box['reply'].describe()})")
        return
    reply = box["reply"]
    time.sleep(0.5)
    left = alive_pid(frozen)
    if left:
        os.kill(frozen, signal.SIGKILL)
    alive, _ = healthy(target)
    in_time = reply.status is not None and reply.elapsed <= TRANSCODE_TIMEOUT_SECONDS + 15
    report(reply.status == 503 and in_time and not left and alive, "frozen_transcode_killed",
           f"ffmpeg pid {frozen} frozen (limit {TRANSCODE_TIMEOUT_SECONDS} s) -> {reply.describe()}; "
           f"ffmpeg still there: {left}; server alive after: {alive}")


def check_trackers(target, args, assets):
    speech = assets.read(assets.speech_webm())

    def tracked(session):
        reply = upload(target, "slice-1.webm", speech, {"diarize": "true", "session_id": session})
        body = reply.json()
        return body.get("_session_tracked"), body.get("_session_tracking_epoch"), reply

    recording = "recording-" + uuid.uuid4().hex
    first, epoch, reply = tracked(recording)
    if first is not True or not epoch:
        report(False, "live_tracker_kept", f"the recording did not get a tracker to begin with: {reply.describe()} "
               "(every tracker may be taken by an earlier run: wait five minutes or restart the copy)")
        return
    others = [tracked("other-" + uuid.uuid4().hex)[0] for _ in range(TRACKER_LIMIT)]
    again, epoch_again, reply = tracked(recording)
    report(again is True and epoch_again == epoch, "live_tracker_kept",
           f"{TRACKER_LIMIT} other callers asked for trackers ({others.count(True)} got one, {others.count(False)} told to go "
           f"untracked); the recording's tracker epoch {'is unchanged' if epoch_again == epoch else f'CHANGED from {epoch} to {epoch_again}'}")
    report(False in others, "newcomer_told_when_full",
           f"with every tracker in use a new caller is answered untracked: {others.count(False)} of {TRACKER_LIMIT}")


def check_absurd_length(target, args, assets):
    head = (f"POST {PATH} HTTP/1.1\r\nHost: {target[0]}\r\nConnection: close\r\n"
            "Content-Type: multipart/form-data; boundary=x\r\nContent-Length: 9000000000000000000\r\n\r\n").encode()
    reply = exchange(target, head, timeout=15)
    time.sleep(1)
    alive, state = healthy(target)
    report(reply.status == 413 and alive, "absurd_content_length_refused",
           f"request head with Content-Length 9000000000000000000 -> {reply.describe()}; "
           f"server alive after: {alive}{'' if alive else ' (' + state.describe() + ')'}")


def check_long_head(target, args, assets):
    head = b"GET /health HTTP/1.1\r\nX-Padding: " + b"a" * (1024 * 1024)
    reply = exchange(target, head, timeout=15)
    alive, _ = healthy(target)
    report(reply.status == 431 and alive, "oversized_head_refused",
           f"1 MiB header line with no end -> {reply.describe()}; server alive after: {alive}")


def clean_environment(**settings):
    return {**{key: os.environ[key] for key in ("HOME", "USER", "LOGNAME", "TMPDIR", "PATH") if key in os.environ}, **settings}


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def check_no_ffmpeg(target, args, assets):
    """Start the build once more with ffmpeg hidden from it: a sandbox whose one rule denies the three places
    the server looks, and what they point at."""
    places = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"]
    hidden = " ".join(f'(literal "{path}")' for path in {*places, *(os.path.realpath(p) for p in places)})
    port = free_port()
    copy = subprocess.Popen(["/usr/bin/sandbox-exec", "-p", f"(version 1)(allow default)(deny file-read* process-exec {hidden})", args.binary],
                            env=clean_environment(FLUIDAUDIO_STT_PORT=str(port), FLUIDAUDIO_STT_BIND_ADDRESS="127.0.0.1"),
                            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        there = ("127.0.0.1", port)
        deadline = time.monotonic() + 180
        while not healthy(there)[0]:
            if copy.poll() is not None or time.monotonic() > deadline:
                report(None, "no_ffmpeg", "the copy with ffmpeg hidden did not become ready")
                return
            time.sleep(1)
        state = healthy(there)[1].json().get("transcoder")
        report(state == "unavailable", "no_ffmpeg_health_says_so", f"/health transcoder: {state!r}")
        reply = upload(there, "slice-1.webm", assets.read(assets.speech_webm()))
        report(reply.status == 500 and "ffmpeg" in str(reply.json().get("error")), "no_ffmpeg_webm_reported",
               f"WebM/Opus without ffmpeg -> {reply.describe()}")
        reply = upload(there, "speech.wav", assets.read(assets.speech_wav()))
        report(reply.status == 200 and "quick brown fox" in str(reply.json().get("text", "")).lower(), "no_ffmpeg_wav_still_works",
               f"WAV without ffmpeg -> {reply.describe()}")
    finally:
        copy.kill()
        copy.wait()


def start_and_expect_refusal(args, name, env, variable):
    """The copy must stop by itself, say which setting it could not use, and never listen."""
    process = subprocess.Popen([args.binary], env=clean_environment(**env), stdin=subprocess.DEVNULL,
                               stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    try:
        _, stderr = process.communicate(timeout=5)
    except subprocess.TimeoutExpired:
        process.kill()
        _, stderr = process.communicate()
        report(False, name, f"{env} -> STILL RUNNING after 5 s (killed); it said: {stderr.decode(errors='replace').strip()[-200:]!r}")
        return
    said = stderr.decode(errors="replace").strip()
    report(process.returncode not in (0, None) and variable in said and "listening" not in said, name,
           f"{env} -> exit {process.returncode}: {said[-200:]!r}")


def check_startup(target, args, assets):
    # 192.0.2.1 (a documentation address no machine has) makes the bind itself impossible, so a build that
    # wrongly fell back to a default port could still not take it.
    for value in (" 5297", "5297 ", "65536", "5o97", "0", ""):
        start_and_expect_refusal(args, f"bad_port_{value!r}_refuses_to_start",
                                 {"FLUIDAUDIO_STT_PORT": value, "FLUIDAUDIO_STT_BIND_ADDRESS": "192.0.2.1"}, "FLUIDAUDIO_STT_PORT")
    port = str(free_port())
    for value in ("localhost", "127.0.0.1 ", "::1", "127.1", "100.64.0.1x", ""):
        start_and_expect_refusal(args, f"bad_bind_{value!r}_refuses_to_start",
                                 {"FLUIDAUDIO_STT_PORT": port, "FLUIDAUDIO_STT_BIND_ADDRESS": value}, "FLUIDAUDIO_STT_BIND_ADDRESS")
    for variable in ("FLUIDAUDIO_STT_MAX_UPLOAD_MB", "FLUIDAUDIO_STT_MAX_AUDIO_SECONDS"):
        for value in ("0", "ten", "-1", ""):
            start_and_expect_refusal(args, f"bad_{variable}_{value!r}_refuses_to_start",
                                     {"FLUIDAUDIO_STT_PORT": port, "FLUIDAUDIO_STT_BIND_ADDRESS": "192.0.2.1", variable: value}, variable)
    # A second copy must not sit on a port another process already answers on (no error from bind for this).
    with socket.socket() as holder:
        holder.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        holder.bind(("0.0.0.0", 0))
        holder.listen(1)
        taken = str(holder.getsockname()[1])
        start_and_expect_refusal(args, "port_already_answered_refuses_to_start",
                                 {"FLUIDAUDIO_STT_PORT": taken, "FLUIDAUDIO_STT_BIND_ADDRESS": "127.0.0.1"}, "FLUIDAUDIO_STT_PORT")


CHECKS = {
    "webm": check_webm,
    "playlist": check_playlist,
    "concat": check_concat_script,
    "not_audio": check_not_audio,
    "empty_audio": check_empty_audio,
    "oversized": check_oversized,
    "overlong": check_overlong,
    "trackers": check_trackers,
    "long_head": check_long_head,
    "frozen": check_frozen_transcode,
    "absurd_length": check_absurd_length,
    "startup": check_startup,
    "no_ffmpeg": check_no_ffmpeg,
}


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--url", required=True, help="the local copy, for example http://127.0.0.1:5297")
    parser.add_argument("--log", help="file the copy writes its log (stderr) to; enables the checks that read it")
    parser.add_argument("--binary", help="a build of this directory; enables the startup checks")
    parser.add_argument("--max-upload-mb", type=int, default=512, help="the copy's FLUIDAUDIO_STT_MAX_UPLOAD_MB")
    parser.add_argument("--max-audio-seconds", type=int, default=14400, help="the copy's FLUIDAUDIO_STT_MAX_AUDIO_SECONDS")
    parser.add_argument("--only", help="comma-separated checks to run: " + ",".join(CHECKS))
    args = parser.parse_args()

    url = urlsplit(args.url)
    if url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost") or not url.port:
        sys.exit("refusing: --url must be http://127.0.0.1:<port>, a copy on this machine")
    if url.port in LIVE_PORTS:
        sys.exit(f"refusing: port {url.port} is the live service; start a second copy on another port")
    if not FFMPEG:
        sys.exit("ffmpeg is needed to make the synthetic uploads")
    target = ("127.0.0.1", url.port)
    names = args.only.split(",") if args.only else list(CHECKS)
    unknown = [name for name in names if name not in CHECKS]
    if unknown:
        sys.exit(f"unknown check(s) {unknown}; known: {','.join(CHECKS)}")
    alive, state = healthy(target)
    if not alive:
        sys.exit(f"the copy at {args.url} is not ready: {state.describe()}")

    assets = Assets()
    try:
        for name in names:
            if name in ("startup", "no_ffmpeg") and not args.binary:
                report(None, name, "no --binary given, so this was not checked")
                continue
            try:
                CHECKS[name](target, args, assets)
            except Exception as failure:  # a check that cannot finish has not passed
                report(False, name, f"the check itself failed: {type(failure).__name__}: {failure}")
    finally:
        shutil.rmtree(assets.dir, ignore_errors=True)
    failed, skipped = results.count(False), results.count(None)
    print(f"\n{results.count(True)} passed, {failed} failed, {skipped} skipped (a skipped check proves nothing)")
    sys.exit(1 if failed else 2 if skipped else 0)


if __name__ == "__main__":
    main()
