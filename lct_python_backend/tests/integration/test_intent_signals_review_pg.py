"""Owner scoping of intent-signal review against real PostgreSQL (ADR-013, 2026-12-22 amendment).

Test intent: lct_app/tests/intent/intent-signals-review.md.
- Only signals and sightings on the owner's non-deleted conversations are listed.
- Review of a foreign, deleted or formalized signal is refused and changes no row.
- A review changes status, human_reviewed and the note only, and persists.
Synthetic rows only, owner ids tagged ITEST-; cleaned up by conversation id.
"""
import asyncio
import uuid
from datetime import datetime, timezone

import pytest
from sqlalchemy import select, text, update

from lct_python_backend import intent_signals_review_api as api
from lct_python_backend.models import Conversation, IntentSignal, IntentSignalSighting
from lct_python_backend.tests.integration.pg_helpers import REQUIRES_DB, cleanup_conversations, pg_session, unique_owner

pytestmark = REQUIRES_DB


def _conversation(owner, deleted=False):
    now = datetime.now(timezone.utc)
    return Conversation(id=uuid.uuid4(), conversation_name=f"ITEST intent {owner[-4:]}", conversation_type="transcript",
                        source_type="text", started_at=now, owner_id=owner, deleted_at=now if deleted else None)


def _signal(conversation, status="active"):
    return IntentSignal(id=uuid.uuid4(), conversation_id=conversation.id, raw_text="Could we keep this open?",
                        context_window="Before. Could we keep this open? After.", speaker_id="S1",
                        source_utterance_ids=[uuid.uuid4()], status=status)


def test_review_is_limited_to_the_owners_live_conversations(monkeypatch):
    owner, other = unique_owner(), unique_owner()
    monkeypatch.setenv("LCT_OWNER_ID", owner)

    async def run():
        async with pg_session() as db:
            mine, deleted, foreign = _conversation(owner), _conversation(owner, deleted=True), _conversation(other)
            keep, done = _signal(mine), _signal(mine, status="formalized")
            gone, theirs = _signal(deleted), _signal(foreign)
            db.add_all([mine, deleted, foreign])
            await db.flush()
            db.add_all([keep, done, gone, theirs])
            await db.flush()
            db.add_all([IntentSignalSighting(intent_signal_id=keep.id, conversation_id=mine.id),
                        IntentSignalSighting(intent_signal_id=keep.id, conversation_id=foreign.id),
                        IntentSignalSighting(intent_signal_id=keep.id, conversation_id=deleted.id)])
            await db.commit()
            # Plain ids: a refused review rolls back, which expires these ORM objects.
            mine_id, deleted_id, foreign_id = mine.id, deleted.id, foreign.id
            keep_id, done_id, gone_id, theirs_id = keep.id, done.id, gone.id, theirs.id
            try:
                listed = await api.list_signals(db, None, 200)
                assert {item.id for item in listed.items} == {str(keep_id), str(done_id)}
                kept = next(item for item in listed.items if item.id == str(keep_id))
                assert [s.conversation_id for s in kept.sightings] == [str(mine_id)]

                for target in (gone_id, theirs_id):
                    with pytest.raises(api.SignalNotFound):
                        await api.review_signal(db, target, api.Review(status="abandoned"), False)
                with pytest.raises(api.ReviewConflict):
                    await api.review_signal(db, done_id, api.Review(status="abandoned"), False)

                reply = await api.review_signal(db, keep_id, api.Review(status="ready", human_review_note=" yes "), True)
                assert (reply.status, reply.human_reviewed, reply.human_review_note) == ("ready", True, "yes")

                # Read back through a separate connection: only committed state is visible there.
                async with pg_session() as other_db:
                    rows = {row.id: row for row in (await other_db.execute(select(IntentSignal).where(
                        IntentSignal.id.in_([keep_id, done_id, gone_id, theirs_id])))).scalars()}
                assert (rows[keep_id].status, rows[keep_id].human_reviewed, rows[keep_id].human_review_note,
                        rows[keep_id].raw_text) == ("ready", True, "yes", "Could we keep this open?")
                assert rows[done_id].status == "formalized" and not rows[done_id].human_reviewed
                for untouched in (gone_id, theirs_id):
                    assert rows[untouched].status == "active" and not rows[untouched].human_reviewed
            finally:
                await cleanup_conversations(db, [mine_id, deleted_id, foreign_id])

    asyncio.run(run())


def test_a_review_waiting_on_a_concurrent_delete_is_refused_after_it_commits(monkeypatch):
    owner = unique_owner()
    monkeypatch.setenv("LCT_OWNER_ID", owner)

    async def run():
        async with pg_session() as setup, pg_session() as deleter, pg_session() as reviewer:
            conversation = _conversation(owner)
            signal = _signal(conversation)
            conversation_id, signal_id = conversation.id, signal.id
            setup.add(conversation)
            await setup.flush()
            setup.add(signal)
            await setup.commit()
            try:
                # The deleter holds the conversation row (uncommitted soft delete).
                await deleter.execute(update(Conversation).where(Conversation.id == conversation_id)
                                      .values(deleted_at=datetime.now(timezone.utc)))
                deleter_pid = (await deleter.execute(text("SELECT pg_backend_pid()"))).scalar_one()
                reviewer_pid = (await reviewer.execute(text("SELECT pg_backend_pid()"))).scalar_one()
                pending = asyncio.ensure_future(
                    api.review_signal(reviewer, signal_id, api.Review(status="ready"), False))
                # Wait until PostgreSQL itself reports the review blocked by the deleter.
                async with pg_session() as observer:
                    for _ in range(100):
                        blockers = (await observer.execute(text("SELECT pg_blocking_pids(:pid)"),
                                                           {"pid": reviewer_pid})).scalar_one()
                        if deleter_pid in (blockers or []):
                            break
                        assert not pending.done(), "the review finished without waiting for the conversation lock"
                        await asyncio.sleep(0.05)
                    else:
                        pytest.fail("the review was never blocked by the uncommitted delete")
                await deleter.commit()
                with pytest.raises(api.SignalNotFound):
                    await asyncio.wait_for(pending, timeout=10)
                async with pg_session() as check:
                    row = (await check.execute(select(IntentSignal).where(IntentSignal.id == signal_id))).scalar_one()
                assert row.status == "active" and not row.human_reviewed
            finally:
                await deleter.rollback()
                await cleanup_conversations(setup, [conversation_id])

    asyncio.run(run())
