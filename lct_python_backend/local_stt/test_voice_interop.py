"""Test the internal ECAPA wire contract on isolated ASGI fixtures.

- Accept only bounded, complete 16 kHz PCM windows from a local non-browser caller.
- Return a unit 192-value ECAPA embedding from independently encoded windows.
- Refuse a bad checkpoint response or unavailable model without returning PCM or vectors.
"""
import math
from pathlib import Path
import sys

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).parent))
import server  # noqa: E402


ROUTE = '/internal/voice/ecapa'
PCM = b'\x00\x08' * 80_000
HEADERS = {'Content-Type': 'application/octet-stream'}


def client(host='127.0.0.1', base_url='http://127.0.0.1'):
    return TestClient(server.app, client=(host, 50000), base_url=base_url)


@pytest.mark.parametrize('host,base_url,extra', [
    ('100.70.0.1', 'http://127.0.0.1', {}),
    ('127.0.0.1', 'http://example.test', {}),
    ('127.0.0.1', 'http://127.0.0.1', {'Origin': 'https://example.test'}),
    ('127.0.0.1', 'http://127.0.0.1', {'X-Forwarded-For': '127.0.0.1'}),
    ('127.0.0.1', 'http://127.0.0.1', {'Sec-Fetch-Site': 'same-origin'}),
])
def test_ecapa_refuses_nonlocal_or_browser_requests(host, base_url, extra, monkeypatch):
    def refused_model():
        pytest.fail('Refusal must happen before model access')

    monkeypatch.setattr(server, '_get_ecapa', refused_model)
    response = client(host, base_url).post(ROUTE, content=PCM, headers={**HEADERS, **extra})
    assert response.status_code == 403


@pytest.mark.parametrize('payload', [PCM[:80_000], PCM[:-1], PCM * 3])
def test_ecapa_refuses_incomplete_or_unbounded_pcm(payload):
    assert client().post(ROUTE, content=payload, headers=HEADERS).status_code == 400


def test_ecapa_encodes_and_combines_independent_windows(monkeypatch):
    import torch

    class Encoder:
        def encode_batch(self, clips):
            assert tuple(clips.shape) == (2, 40_000)
            assert clips[0, 0].item() == 1 / 16
            assert clips[1, 0].item() == 1 / 32
            output = torch.zeros(2, 1, 192)
            output[:, 0, 0] = torch.tensor([2.0, 0.8])
            output[1, 0, 1] = 0.6
            return output

    monkeypatch.setattr(server, '_get_ecapa', lambda: Encoder())
    result = client().post(ROUTE, content=PCM[:80_000] + b'\x00\x04' * 40_000, headers=HEADERS)
    assert result.status_code == 200
    body = result.json()
    assert body['model_id'] == 'ecapa-tdnn-192'
    assert len(body['embedding']) == 192 and math.hypot(*body['embedding']) == pytest.approx(1)
    assert body['embedding'][1] == pytest.approx(0.6 / math.hypot(1.8, 0.6))
    assert result.headers['Cache-Control'] == 'no-store'


def test_ecapa_unavailable_encoder_returns_no_vector(monkeypatch):
    monkeypatch.setattr(server, '_get_ecapa', lambda: None)
    result = client().post(ROUTE, content=PCM, headers=HEADERS)
    assert result.status_code == 503
    assert result.json() == {'error': 'voice_encoder_unavailable'}


@pytest.mark.parametrize('shape,value', [((2, 1, 192), 0), ((1, 384), 1), ((2, 1, 192), float('nan'))])
def test_ecapa_refuses_malformed_model_output(shape, value, monkeypatch):
    import torch

    class MalformedEncoder:
        def encode_batch(self, _clips):
            return torch.full(shape, value, dtype=torch.float32)

    monkeypatch.setattr(server, '_get_ecapa', lambda: MalformedEncoder())
    result = client().post(ROUTE, content=PCM, headers=HEADERS)
    assert result.status_code == 503
    assert result.json() == {'error': 'voice_encoder_unavailable'}


def test_window_contract_keeps_independent_vectors_and_refuses_bad_framing(monkeypatch):
    import torch

    class Encoder:
        def encode_batch(self, clips):
            assert tuple(clips.shape) == (3, 80000)
            return torch.eye(192)[:3] * 3

    monkeypatch.setattr(server, '_get_ecapa', lambda: Encoder())
    headers = {**HEADERS, 'X-Voice-Window-Frames': '80000'}
    response = client().post(ROUTE, content=PCM * 3, headers=headers)
    assert response.status_code == 200
    assert response.json() == {'model_id': 'ecapa-tdnn-192', 'windows': torch.eye(192)[:3].tolist()}
    for size, data in [('80000', PCM), ('40000', PCM * 3), ('80000', PCM * 3 + b'x'), ('39999', PCM), ('nan', PCM)]:
        response = client().post(ROUTE, content=data, headers={**HEADERS, 'X-Voice-Window-Frames': size})
        assert response.status_code == 400
