"""Encode FluidAudio's solo windows in Indra's Net's ECAPA space."""

import asyncio
import logging

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool
from starlette.requests import ClientDisconnect


MODEL_ID = 'ecapa-tdnn-192'
DIMENSIONS = 192
WINDOW_FRAMES = 40_000  # 2.5 s of 16 kHz mono audio
WINDOW_BYTES = WINDOW_FRAMES * 2
PCM_LENGTHS = {WINDOW_BYTES * windows for windows in (2, 3, 4)}
_client_hosts = {'127.0.0.1', '::1', '[::1]'}
_slot = asyncio.Lock()
log = logging.getLogger('lct_local_stt')


def _error(status, code):
    return JSONResponse({'error': code}, status_code=status, headers={'Cache-Control': 'no-store'})


def _encode_windows(raw_pcm, get_encoder, frames=None):
    import numpy as np
    import torch

    encoder = get_encoder()
    if encoder is None:
        return None
    windows = np.frombuffer(raw_pcm, dtype='<i2').astype(np.float32).reshape(-1, frames or WINDOW_FRAMES) / 32768.0
    with torch.inference_mode():
        encoded = encoder.encode_batch(torch.from_numpy(windows))
        if encoded.ndim < 2 or encoded.shape[0] != len(windows):
            return None
        vectors = encoded.flatten(start_dim=1)
        if vectors.shape[1] != DIMENSIONS or not torch.isfinite(vectors).all():
            return None
        lengths = torch.linalg.vector_norm(vectors, dim=1, keepdim=True)
        if not torch.isfinite(lengths).all() or (lengths <= 1e-12).any():
            return None
        normalized = vectors / lengths
        if frames is not None:
            return normalized.cpu().tolist()
        mean = normalized.mean(dim=0)
        length = torch.linalg.vector_norm(mean)
        if not torch.isfinite(length) or length <= 1e-12:
            return None
        return (mean / length).cpu().tolist()


async def encode_scoped_voice(request: Request, get_encoder):
    headers = request.headers
    if (request.client is None or request.client.host not in _client_hosts
            or request.url.hostname not in _client_hosts or 'origin' in headers
            or any(key.startswith(('forwarded', 'x-forwarded-', 'sec-fetch-')) for key in headers)):
        return _error(403, 'voice_encoder_loopback_only')
    length = headers.get('content-length', '')
    # New Swift clients qualify each window in ECAPA space. The old
    # aggregate contract remains available for the previous signed build.
    frames = None
    allowed = PCM_LENGTHS
    if 'x-voice-window-frames' in headers:
        value = headers['x-voice-window-frames']
        if value not in ('40000', '80000'):
            return _error(400, 'invalid_voice_windows')
        frames = int(value)
        allowed = {frames * 2 * n for n in (2, 3, 4)}
    if (headers.get('content-type') != 'application/octet-stream'
            or not length.isascii() or not length.isdigit() or len(length) > 6
            or int(length) not in allowed):
        return _error(400, 'invalid_voice_windows')
    if _slot.locked():
        return _error(503, 'voice_encoder_busy')
    async with _slot:
        try:
            raw = bytearray()
            async with asyncio.timeout(3):
                async for chunk in request.stream():
                    if len(raw) + len(chunk) > int(length):
                        return _error(400, 'invalid_voice_windows')
                    raw.extend(chunk)
        except (TimeoutError, ClientDisconnect):
            return _error(400, 'incomplete_voice_windows')
        if len(raw) != int(length):
            return _error(400, 'invalid_voice_windows')
        try:
            embedding = await run_in_threadpool(_encode_windows, raw, get_encoder, frames)
        except Exception as error:
            log.warning('ECAPA solo-window encoding failed: %s', type(error).__name__)
            embedding = None
        if embedding is None:
            return _error(503, 'voice_encoder_unavailable')
        key = 'windows' if frames else 'embedding'
        return JSONResponse({'model_id': MODEL_ID, key: embedding}, headers={'Cache-Control': 'no-store'})
