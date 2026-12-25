"""The LCT backend names itself to the M5 speech services.

Test intent:
  - A backend HTTP transcription request carries ``X-Client: lct-backend``, so the
    M5's per-caller usage log (local_stt/usage_log.py) can attribute it beyond its IP.
  - The header carries no user data: it is the fixed client name.
"""
import os

os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost/test_db")

import httpx
import pytest

from lct_python_backend.services.stt.stt_provider_transports import (
    SttSessionDefaults,
    transcribe_backend_http_candidate,
)


@pytest.mark.asyncio
async def test_backend_http_transcription_sends_the_client_name():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["x-client"] = request.headers.get("x-client")
        return httpx.Response(200, json={"text": "hello"})

    defaults = SttSessionDefaults(provider="whisper", http_url="http://127.0.0.1:5095/v1/audio/transcriptions",
                                  model="", language="en")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as client:
        text, _segments, _diarized = await transcribe_backend_http_candidate(
            client, {"provider": "whisper"}, b"\x00\x00" * 160, b"RIFF....", defaults=defaults)
    assert text == "hello"
    assert seen["x-client"] == "lct-backend"
