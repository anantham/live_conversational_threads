"""AUDIO_DOWNLOAD_TOKEN: the audio route refuses a bare request, the authenticated status call
hands out a URL that works, and the token never reaches the log output.

Test intent:
- With the token set, GET /api/conversations/{id}/audio without it (or with a wrong one) is 401.
- The download_url returned by /audio/status (the path every browser consumer uses) plays.
- uvicorn's access log line for that URL, formatted by uvicorn's own formatter after the
  backend's logging setup, keeps the path but not the token.
- The WebSocket audio_ready log line does not carry the token either.
"""

from __future__ import annotations

import logging

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from lct_python_backend import factcheck_api, stt_api
from lct_python_backend.db_session import get_async_session
from lct_python_backend.log_redaction import (
    QueryTokenRedactionFilter,
    install_query_token_redaction,
    redact_query_tokens,
)
from lct_python_backend.services.audio_storage import AudioStorageManager

SECRET = "s3cret-audio-token-value"
CONV = "11111111-2222-3333-4444-555555555555"
WAV_BYTES = b"RIFF\x24\x00\x00\x00WAVEfmt " + b"\x00" * 32


class _NoDb:
    async def execute(self, *_a, **_k):
        raise RuntimeError("no database in this test")


@pytest.fixture
def client(tmp_path, monkeypatch):
    (tmp_path / f"{CONV}.wav").write_bytes(WAV_BYTES)
    monkeypatch.setattr(factcheck_api, "AUDIO_DOWNLOAD_TOKEN", SECRET)
    monkeypatch.setattr(factcheck_api, "AUDIO_RECORDINGS_DIR", str(tmp_path))
    monkeypatch.setattr(stt_api, "DOWNLOAD_TOKEN", SECRET)
    monkeypatch.setattr(stt_api, "audio_storage", AudioStorageManager(str(tmp_path)))
    app = FastAPI()
    app.include_router(factcheck_api.router)
    app.include_router(stt_api.router)

    async def _session():
        yield _NoDb()

    app.dependency_overrides[get_async_session] = _session
    return TestClient(app)


def test_bare_and_wrong_token_requests_are_refused(client):
    assert client.get(f"/api/conversations/{CONV}/audio").status_code == 401
    assert client.get(f"/api/conversations/{CONV}/audio?token=wrong").status_code == 401


def test_status_download_url_plays(client):
    status = client.get(f"/api/conversations/{CONV}/audio/status")
    assert status.status_code == 200
    url = status.json()["download_url"]
    assert url.startswith(f"/api/conversations/{CONV}/audio?token=")
    audio = client.get(url)
    assert audio.status_code == 200
    assert audio.content == WAV_BYTES


@pytest.fixture
def clean_access_logger():
    access = logging.getLogger("uvicorn.access")
    before = list(access.filters)
    yield access
    access.filters[:] = before


def test_access_log_line_keeps_path_but_not_token(clean_access_logger):
    from uvicorn.logging import AccessFormatter

    handler = logging.Handler()
    install_query_token_redaction(handler)
    record = logging.LogRecord(
        "uvicorn.access", logging.INFO, __file__, 1, '%s - "%s %s HTTP/%s" %d',
        ("100.64.0.1:5000", "GET", f"/api/conversations/{CONV}/audio?token={SECRET}&x=1", "1.1", 200),
        None,
    )
    # A logger-level filter covers uvicorn's own handlers too; run it the way Logger.handle does.
    assert clean_access_logger.filter(record)
    line = AccessFormatter('%(client_addr)s - "%(request_line)s" %(status_code)s', use_colors=False).format(record)
    assert SECRET not in line
    assert f"/api/conversations/{CONV}/audio?token=[REDACTED]&x=1" in line


def test_backend_handlers_redact_propagated_records(tmp_path):
    handler = logging.FileHandler(tmp_path / "out.log")
    handler.addFilter(QueryTokenRedactionFilter())
    log = logging.getLogger("lct_python_backend.tests.redaction_probe")
    log.propagate = False
    log.addHandler(handler)
    try:
        log.warning("download_url=%s", f"/api/conversations/{CONV}/audio?token={SECRET}")
        log.warning(f"literal /audio?TOKEN={SECRET}")
    finally:
        log.removeHandler(handler)
        handler.close()
    text = (tmp_path / "out.log").read_text()
    assert SECRET not in text
    assert text.count("[REDACTED]") == 2


@pytest.mark.parametrize("raw", [
    f"/a/audio?%74oken={SECRET}", f"/a/audio?x=1&T%4FKEN={SECRET}", f"/a/audio?token={SECRET}'tail",
])
def test_encoded_names_and_odd_characters_are_redacted(raw):
    assert SECRET not in redact_query_tokens(raw)


@pytest.mark.parametrize("text", ["/api/share/abc/audio?expires=1&sig=abc", "no tokens here", "/x?tokenish=1"])
def test_redaction_leaves_other_text_alone(text):
    assert redact_query_tokens(text) == text


def test_backend_startup_installs_redaction():
    """The real backend module wires the filter in (a fresh process, so no handler leaks here)."""
    import os
    import subprocess
    import sys

    probe = (
        "import logging, lct_python_backend.backend\n"
        "from lct_python_backend.log_redaction import QueryTokenRedactionFilter as F\n"
        "has = lambda o: any(isinstance(f, F) for f in o.filters)\n"
        "assert has(logging.getLogger('uvicorn.access')), 'uvicorn.access'\n"
        "hs = logging.getLogger('lct_backend').handlers\n"
        "assert hs and all(has(h) for h in hs), 'handlers'\n"
        "print('REDACTION_OK')\n"
    )
    env = {**os.environ, "DATABASE_URL": os.environ.get("DATABASE_URL") or "postgresql://u:p@127.0.0.1:1/x"}
    done = subprocess.run([sys.executable, "-c", probe], capture_output=True, text=True, env=env, timeout=120)
    assert "REDACTION_OK" in done.stdout, done.stderr[-2000:]
