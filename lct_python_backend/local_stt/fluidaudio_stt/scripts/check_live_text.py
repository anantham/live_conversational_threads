#!/usr/bin/env python3
"""Behaviour check for live-slice text in fluidaudio-stt (macOS, needs the local models).

Test intent:
- An upload marked live_slice=true takes its text from the server named by
  FLUIDAUDIO_STT_LIVE_TEXT_URL; an unmarked upload never does.
- No reply from that server can cost words Parakeet heard: busy, an error status, an
  unreadable body, an empty transcript, no answer in time and a refused connection all
  return Parakeet's text and name the reason in _text_fallback.
- Every word of a live-text reply reaches `segments`, whether its words are fully timed,
  partly timed, or not timed at all.
- A live-text server that is up but not finishing its reply costs one slice the 15 s limit,
  not every slice: it is then left alone for a while.
- Only a bare language code is forwarded.
- A mis-set address stops the server at startup; an empty one means off.

It starts a stand-in for the second server and a scratch copy of the built binary on
loopback ports, so the installed service is not touched. Run after `swift build`:

    python3 scripts/check_live_text.py [--binary PATH] [--skip-slow]

--skip-slow leaves out the wedged-server case, which takes the 15 s limit to run.
"""
import argparse, http.server, json, os, pathlib, re, socket, subprocess, sys, tempfile, threading, time, urllib.request

# A fallback is prompt when it does not wait out the server's 15 s live-text limit.
PROMPT_SECONDS = 12
MODE = {"name": "words"}
SEEN = {"language": None}

REPLIES = {
    "words": {"text": "Alpha beta. Gamma delta.", "_engine": "stand-in", "_model": "m1", "segments": [
        {"start": 0.0, "end": 2.0, "text": "Alpha beta. Gamma delta.", "words": [
            {"word": "Alpha", "start": 0.1, "end": 0.4}, {"word": "beta.", "start": 0.5, "end": 0.9},
            {"word": "Gamma", "start": 1.1, "end": 1.4}, {"word": "delta.", "start": 1.5, "end": 1.9}]}]},
    "segments_only": {"text": "Whole segment only. Second one.", "_engine": "stand-in", "segments": [
        {"start": 0.5, "end": 2.0, "text": "Whole segment only."}, {"start": 2.2, "end": 3.0, "text": "Second one."}]},
    "partly_timed": {"text": "One two three.", "_engine": "stand-in", "segments": [
        {"start": 0.2, "end": 1.6, "text": "One two three.", "words": [
            {"word": "One", "start": 0.2, "end": 0.5}, {"word": "two", "start": None, "end": None},
            {"word": "three.", "start": 1.1, "end": 1.6}]}]},
    "one_untimed_segment": {"text": "Timed part. Untimed part.", "_engine": "stand-in", "segments": [
        {"start": 0.0, "end": 1.0, "text": "Timed part."}, {"start": None, "end": None, "text": "Untimed part."}]},
    # Written without spaces between words: joining the words with spaces would change the text.
    "unspaced_words": {"text": "三个字。", "_engine": "stand-in", "segments": [
        {"start": 0.0, "end": 1.2, "text": "三个字。", "words": [
            {"word": "三", "start": 0.0, "end": 0.4}, {"word": "个", "start": 0.4, "end": 0.8},
            {"word": "字。", "start": 0.8, "end": 1.2}]}]},
    "word_not_text": {"text": "One two three.", "_engine": "stand-in", "segments": [
        {"start": 0.2, "end": 1.6, "text": "One two three.", "words": [
            {"word": "One", "start": 0.2, "end": 0.5}, {"word": 2, "start": 0.6, "end": 0.9},
            {"word": "three.", "start": 1.1, "end": 1.6}]}]},
    "text_beyond_segments": {"text": "First part. Second part.", "_engine": "stand-in", "segments": [
        {"start": 0.0, "end": 1.0, "text": "First part."}]},
    "text_only_in_segments": {"text": "", "_engine": "stand-in", "segments": [
        {"start": 0.0, "end": 1.0, "text": "Only in segments."}]},
    "empty": {"text": "", "segments": [], "_engine": "stand-in"},
    "no_text_field": {"segments": []},
}


class StandIn(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        found = re.search(rb'name="language"\r\n\r\n(.*?)\r\n--', body, re.S)
        SEEN["requests"] = SEEN.get("requests", 0) + 1
        SEEN["language"] = found.group(1).decode() if found else None
        mode = MODE["name"]
        status, payload = 200, b""
        if mode == "busy":
            status = 503
        elif mode == "http_500":
            status, payload = 500, b'{"error": "boom"}'
        elif mode == "junk":
            payload = b"<html>not json</html>"
        elif mode == "trickle":
            # Up, answering, never finishing: a byte every 2 s keeps the request's idle timer
            # from firing, so only a limit on the whole exchange can end it.
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            try:
                for _ in range(20):
                    self.wfile.write(b" ")
                    self.wfile.flush()
                    time.sleep(2)
            except OSError:
                pass
            return
        else:
            payload = json.dumps(REPLIES[mode]).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def post(port, clip, **fields):
    boundary = "check-live-text"
    parts = [f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode() for k, v in fields.items()]
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="clip.aiff"\r\n\r\n'.encode()
                 + clip + f"\r\n--{boundary}--\r\n".encode())
    request = urllib.request.Request(
        f"http://127.0.0.1:{port}/v1/audio/transcriptions", data=b"".join(parts),
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    started = time.time()
    with urllib.request.urlopen(request, timeout=60) as reply:
        return json.load(reply), time.time() - started


def start(binary, port, url, log):
    env = dict(os.environ, FLUIDAUDIO_STT_PORT=str(port), FLUIDAUDIO_STT_BIND_ADDRESS="127.0.0.1")
    if url is None:
        env.pop("FLUIDAUDIO_STT_LIVE_TEXT_URL", None)
    else:
        env["FLUIDAUDIO_STT_LIVE_TEXT_URL"] = url
    return subprocess.Popen([binary], env=env, stdout=log, stderr=log)


def wait_healthy(port, process):
    for _ in range(120):
        if process.poll() is not None:
            raise SystemExit(f"server on {port} exited with {process.returncode} before becoming healthy")
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=2) as reply:
                health = json.load(reply)
                # Another program may hold the port; only this server names this engine.
                if health.get("status") == "healthy" and health.get("engine") == "fluidaudio-parakeet":
                    return health
        except (OSError, ValueError):
            pass
        time.sleep(0.5)
    raise SystemExit(f"server on {port} did not become healthy")


def free_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def main():
    here = pathlib.Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", default=str(here / ".build/release/fluidaudio-stt"))
    parser.add_argument("--port", type=int, default=0, help="scratch server port (default: any free port)")
    parser.add_argument("--stand-in-port", type=int, default=0, help="stand-in port (default: any free port)")
    parser.add_argument("--skip-slow", action="store_true", help="skip the 15 s no-answer case")
    args = parser.parse_args()
    args.port = args.port or free_port()
    args.stand_in_port = args.stand_in_port or free_port()

    failures = []

    def check(name, ok, detail=""):
        print(f"{'PASS' if ok else 'FAIL'}  {name}{'' if ok else '  -- ' + str(detail)}", flush=True)
        if not ok:
            failures.append(name)

    work = pathlib.Path(tempfile.mkdtemp(prefix="check-live-text-"))
    clip_path = work / "clip.aiff"
    # Starts at the start of a sentence, which Parakeet transcribes reliably.
    subprocess.run(["say", "-o", str(clip_path), "The quarterly numbers look better than we expected, so let us review the plan together."], check=True)
    clip = clip_path.read_bytes()
    log = open(work / "server.log", "w")
    print(f"scratch server on 127.0.0.1:{args.port}, stand-in on 127.0.0.1:{args.stand_in_port}, log {work / 'server.log'}", flush=True)

    stand_in = http.server.ThreadingHTTPServer(("127.0.0.1", args.stand_in_port), StandIn)
    threading.Thread(target=stand_in.serve_forever, daemon=True).start()
    live_url = f"http://127.0.0.1:{args.stand_in_port}/v1/audio/transcriptions"

    for bad in ("127.0.0.1:5095/v1/audio/transcriptions", "ftp://host/path", "http://"):
        refused = subprocess.run([args.binary], env=dict(os.environ, FLUIDAUDIO_STT_PORT=str(args.port),
                                 FLUIDAUDIO_STT_BIND_ADDRESS="127.0.0.1", FLUIDAUDIO_STT_LIVE_TEXT_URL=bad),
                                 capture_output=True, text=True, timeout=30)
        check(f"refuses to start with address {bad!r}", refused.returncode == 1 and "FATAL" in refused.stderr,
              (refused.returncode, refused.stderr[-200:]))

    server = start(args.binary, args.port, "   ", log)
    try:
        check("an empty address means off", wait_healthy(args.port, server).get("live_text") == "off")
        reply, _ = post(args.port, clip, live_slice="true")
        check("off: a live slice is transcribed by Parakeet",
              reply["_text_engine"] == "fluidaudio-parakeet" and reply["_text_fallback"] is None and reply["text"].strip(), reply)
    finally:
        server.terminate(); server.wait()

    server = start(args.binary, args.port, live_url, log)
    try:
        check("health reports live text configured", wait_healthy(args.port, server).get("live_text") == "configured")
        own_text = post(args.port, clip)[0]
        check("an unmarked upload is transcribed by Parakeet and never sent on",
              own_text["_text_engine"] == "fluidaudio-parakeet" and own_text["_text_fallback"] is None and own_text["text"].strip(), own_text)
        parakeet_text = own_text["text"]

        def live(mode, **fields):
            MODE["name"] = mode
            return post(args.port, clip, live_slice="true", **fields)

        def said(reply):
            return " ".join(segment["text"] for segment in reply["segments"])

        reply, _ = live("words")
        check("timed words: text and engine come from the live-text server",
              reply["text"] == "Alpha beta. Gamma delta." and reply["_text_engine"] == "stand-in"
              and reply["_text_model"] == "m1" and reply["_text_fallback"] is None and reply["_engine"] == "fluidaudio-parakeet", reply)
        check("timed words: sentences keep their word times",
              [(s["text"], s["start"], s["end"]) for s in reply["segments"]] == [("Alpha beta.", 0.1, 0.9), ("Gamma delta.", 1.1, 1.9)],
              reply["segments"])

        reply, _ = live("segments_only")
        check("segment timing only: each segment is kept with its times",
              [(s["text"], s["start"], s["end"]) for s in reply["segments"]] == [("Whole segment only.", 0.5, 2.0), ("Second one.", 2.2, 3.0)],
              reply["segments"])

        reply, _ = live("partly_timed")
        check("partly timed words: the untimed word is not dropped", said(reply) == "One two three.", reply["segments"])

        reply, _ = live("one_untimed_segment")
        check("an untimed segment: every word still reaches segments", said(reply) == "Timed part. Untimed part.", reply["segments"])

        reply, _ = live("unspaced_words")
        check("words written without spaces are not spaced apart", said(reply) == "三个字。" and reply["text"] == "三个字。", reply["segments"])

        reply, _ = live("word_not_text")
        check("a word entry that is not text: the segment's own text is kept", said(reply) == "One two three.", reply["segments"])

        reply, _ = live("text_beyond_segments")
        check("text the segments do not cover still reaches segments", said(reply) == "First part. Second part.", reply["segments"])

        reply, _ = live("text_only_in_segments")
        check("an empty text with spoken segments is not treated as silence",
              reply["text"] == "Only in segments." and said(reply) == "Only in segments." and reply["_text_fallback"] is None, reply)

        for mode, reason in (("busy", "busy"), ("http_500", "http_500"), ("junk", "malformed_reply"),
                             ("no_text_field", "malformed_reply"), ("empty", "empty_reply")):
            reply, seconds = live(mode)
            check(f"{mode}: Parakeet's words are returned, reason {reason}",
                  reply["text"] == parakeet_text and reply["_text_engine"] == "fluidaudio-parakeet"
                  and reply["_text_fallback"] == reason and seconds < PROMPT_SECONDS, (reply.get("text"), reply.get("_text_fallback"), seconds))

        live("words", language="en-US")
        check("language en-US is forwarded as en", SEEN["language"] == "en", SEEN["language"])
        for value in ("en\r\nX-Injected: 1", "en\n-US", "english", "e"):
            live("words", language=value)
            check(f"language {value!r} is not forwarded", SEEN["language"] is None, SEEN["language"])

        # The stand-in answers "nothing said", the reply that would hide the failure.
        MODE["name"] = "empty"
        before = SEEN["requests"]
        try:
            outcome = post(args.port, b"not audio at all " * 40, live_slice="true")[0]
        except urllib.error.HTTPError as error:
            outcome = error.code
        check("an upload that is not audio is an error, not an empty transcript", outcome in (415, 500), outcome)
        check("an upload that is not audio is never sent on", SEEN["requests"] == before, SEEN["requests"] - before)

        stand_in.shutdown(); stand_in.server_close()
        reply, seconds = post(args.port, clip, live_slice="true")
        check("live-text server down: Parakeet's words, reason unreachable",
              reply["text"] == parakeet_text and reply["_text_fallback"] == "unreachable" and seconds < PROMPT_SECONDS,
              (reply.get("_text_fallback"), seconds))
    finally:
        server.terminate(); server.wait()

    if not args.skip_slow:
        # Its own server: the pause that follows a timeout would get in the way of the cases above.
        wedged = http.server.ThreadingHTTPServer(("127.0.0.1", free_port()), StandIn)
        threading.Thread(target=wedged.serve_forever, daemon=True).start()
        server = start(args.binary, args.port, f"http://127.0.0.1:{wedged.server_address[1]}/v1/audio/transcriptions", log)
        try:
            wait_healthy(args.port, server)
            MODE["name"] = "trickle"
            reply, seconds = post(args.port, clip, live_slice="true")
            check("a reply that never finishes: Parakeet's words once the 15 s limit passes",
                  reply["text"] == parakeet_text and reply["_text_fallback"] == "timeout" and 14 < seconds < 25,
                  (reply.get("_text_fallback"), seconds))
            MODE["name"] = "words"
            reply, seconds = post(args.port, clip, live_slice="true")
            check("the next slice does not wait on that server again",
                  reply["text"] == parakeet_text and reply["_text_fallback"] == "paused_after_timeout" and seconds < PROMPT_SECONDS,
                  (reply.get("_text_fallback"), seconds))
        finally:
            server.terminate(); server.wait()
    log.close()

    print(f"\n{'ALL PASSED' if not failures else str(len(failures)) + ' FAILED: ' + '; '.join(failures)}")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
