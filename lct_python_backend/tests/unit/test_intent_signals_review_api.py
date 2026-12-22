"""Test intent: owner-only intent signal review for the Site panel (ADR-013 amendment 2026-12-22).

- No configured backend token: every route refuses (503), never serves rows.
- A missing or wrong bearer token is refused (401) before any database work.
- Reads and reviews are limited to the configured owner's conversations that are not deleted.
- Unknown status filters are refused loudly; "all" lifts the filter.
- Review sets only status/human_reviewed/note and commits; formalized signals are refused (409);
  a signal outside the owner's conversations is a 404.
"""
from __future__ import annotations

import asyncio
import os
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://test:test@localhost/test_db")

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.dialects import postgresql

from lct_python_backend import auth_policy, intent_signals_review_api as api
policy = auth_policy

TOKEN = "owner-token-for-tests"


def _signal(**overrides):
    values = dict(id=uuid.uuid4(), conversation_id=uuid.uuid4(), raw_text="Could we keep this question open?",
                  context_window="Earlier turn. Could we keep this question open? Later turn.", speaker_id="S1",
                  source_utterance_ids=[uuid.uuid4()], status="active", emerged_at=None,
                  detection_confidence=0.8, human_reviewed=False, human_review_note=None, updated_at=None)
    values.update(overrides)
    return SimpleNamespace(**values)


def _client(monkeypatch, token=TOKEN, listed=None):
    monkeypatch.setattr(policy, "AUTH_TOKEN", token)
    monkeypatch.setattr(policy, "ADMIN_AUTH_TOKEN", None)
    calls = []

    async def fake_list(db, statuses, limit):
        calls.append((statuses, limit))
        return listed or api.SignalList(count=0, items=[])

    async def fake_session():
        yield object()

    monkeypatch.setattr(api, "list_signals", fake_list)
    app = FastAPI()
    app.include_router(api.router)
    app.dependency_overrides[api.get_async_session] = fake_session
    return TestClient(app), calls


def test_refuses_every_request_when_no_token_is_configured(monkeypatch):
    client, calls = _client(monkeypatch, token=None)
    assert client.get(api.PREFIX, headers={"Authorization": "Bearer anything"}).status_code == 503
    assert client.patch(f"{api.PREFIX}/{uuid.uuid4()}", json={"status": "ready"}).status_code == 503
    assert calls == []


@pytest.mark.parametrize("header", [None, "Bearer wrong", f"Basic {TOKEN}", TOKEN])
def test_refuses_a_missing_or_wrong_token_before_reading(monkeypatch, header):
    client, calls = _client(monkeypatch)
    response = client.get(api.PREFIX, headers={"Authorization": header} if header else {})
    assert response.status_code == 401
    assert calls == []


def test_lists_with_the_owner_token_and_default_statuses(monkeypatch):
    item = api.serialize(_signal(), "Garden call", [])
    client, calls = _client(monkeypatch, listed=api.SignalList(count=1, items=[item]))
    response = client.get(api.PREFIX, headers={"Authorization": f"Bearer {TOKEN}"})
    assert response.status_code == 200
    assert response.json()["items"][0]["raw_text"] == "Could we keep this question open?"
    assert response.json()["items"][0]["conversation_name"] == "Garden call"
    assert calls == [(["active", "accumulating", "ready"], 50)]


def test_status_filter_is_strict(monkeypatch):
    client, calls = _client(monkeypatch)
    auth = {"Authorization": f"Bearer {TOKEN}"}
    assert client.get(f"{api.PREFIX}?status=active,invented", headers=auth).status_code == 422
    assert client.get(f"{api.PREFIX}?status=all", headers=auth).status_code == 200
    assert calls == [(None, 50)]


def test_admin_middleware_also_gates_the_prefix():
    assert auth_policy.requires_admin_auth(f"{api.PREFIX}/{uuid.uuid4()}", "PATCH")
    assert auth_policy.requires_admin_auth(api.PREFIX, "GET")


def _sql(statement):
    return str(statement.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}))


def test_list_query_is_limited_to_live_conversations_of_the_owner(monkeypatch):
    monkeypatch.setenv("LCT_OWNER_ID", "usr_owner")
    sql = _sql(api.list_query(["ready"], 7))
    assert "conversations.owner_id = 'usr_owner'" in sql
    assert "conversations.deleted_at IS NULL" in sql
    assert "intent_signals.status IN ('ready')" in sql
    assert "LIMIT 7" in sql


def _db_returning(row):
    result = MagicMock()
    result.first.return_value = row
    sightings = MagicMock()
    sightings.scalars.return_value.all.return_value = []
    db = MagicMock()
    db.execute = AsyncMock(side_effect=[result, sightings])
    db.commit = AsyncMock()
    db.rollback = AsyncMock()
    return db


def test_review_changes_only_lifecycle_fields_and_commits(monkeypatch):
    monkeypatch.setenv("LCT_OWNER_ID", "usr_owner")
    signal = _signal()
    before = (signal.raw_text, signal.context_window, list(signal.source_utterance_ids))
    db = _db_returning((signal, "Garden call"))
    result = asyncio.run(api.review_signal(db, signal.id, api.Review(status="ready", human_review_note="  keep  "), True))
    assert (result.status, result.human_reviewed, result.human_review_note) == ("ready", True, "keep")
    assert (signal.raw_text, signal.context_window, list(signal.source_utterance_ids)) == before
    db.commit.assert_awaited_once()
    sql = _sql(db.execute.await_args_list[0].args[0])
    assert "conversations.owner_id = 'usr_owner'" in sql and "conversations.deleted_at IS NULL" in sql
    assert "FOR UPDATE OF conversations, intent_signals" in sql


def test_review_refuses_formalized_and_unknown_signals():
    formalized = _signal(status="formalized")
    db = _db_returning((formalized, None))
    with pytest.raises(api.ReviewConflict):
        asyncio.run(api.review_signal(db, uuid.uuid4(), api.Review(status="abandoned"), False))
    assert formalized.status == "formalized" and not formalized.human_reviewed
    db.commit.assert_not_awaited()
    db = _db_returning(None)
    with pytest.raises(api.SignalNotFound):
        asyncio.run(api.review_signal(db, uuid.uuid4(), api.Review(status="ready"), False))
    db.commit.assert_not_awaited()


def test_a_failure_while_building_the_reply_commits_nothing(monkeypatch):
    signal = _signal()
    db = _db_returning((signal, None))
    found = MagicMock()
    found.first.return_value = (signal, None)
    db.execute = AsyncMock(side_effect=[found, RuntimeError("sightings read failed")])
    with pytest.raises(RuntimeError):
        asyncio.run(api.review_signal(db, signal.id, api.Review(status="ready"), False))
    db.commit.assert_not_awaited()
    db.rollback.assert_awaited_once()


def test_failures_are_logged_without_private_content(monkeypatch, caplog):
    sentinel = "PRIVATE-SENTINEL-7f3a"

    async def failing_list(db, statuses, limit):
        raise ValueError(f"bad row: {sentinel}")

    client, _ = _client(monkeypatch)
    monkeypatch.setattr(api, "list_signals", failing_list)

    async def failing_review(db, signal_id, review, note_given):
        raise RuntimeError(f"UPDATE ... note={sentinel}")

    monkeypatch.setattr(api, "review_signal", failing_review)
    auth = {"Authorization": f"Bearer {TOKEN}"}
    with caplog.at_level("DEBUG"):
        assert client.get(api.PREFIX, headers=auth).status_code == 500
        response = client.patch(f"{api.PREFIX}/{uuid.uuid4()}", json={"status": "ready", "human_review_note": sentinel}, headers=auth)
    assert response.status_code == 500 and sentinel not in response.text
    assert "ValueError" in caplog.text and "RuntimeError" in caplog.text
    assert sentinel not in caplog.text
