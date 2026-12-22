"""Owner-only review of saved intent signals (ADR-013, 2026-12-22 amendment).

The Site's review panel reads this from the owner's browser over the tailnet.
Every route requires the backend bearer token and fails closed when none is
configured. Rows are limited to conversations of the configured owner that are
not deleted. Review changes only `status` (ready or abandoned), `human_reviewed`
and the optional note; the detected text and its source anchors never change.
"""

from __future__ import annotations

import logging
import uuid
from collections import defaultdict
from datetime import datetime, timezone
from typing import Dict, List, Literal, Optional

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from lct_python_backend import auth_policy
from lct_python_backend.db_session import get_async_session
from lct_python_backend.models import Conversation, IntentSignal, IntentSignalSighting
from lct_python_backend.services.owner_context import get_current_owner_id

logger = logging.getLogger(__name__)

PREFIX = "/api/intent-signals"
DEFAULT_STATUSES = ("active", "accumulating", "ready")
STATUSES = frozenset({"active", "accumulating", "ready", "formalized", "abandoned"})
MAX_NOTE = 2000


def require_owner_token(request: Request) -> None:
    """The owner's backend token, checked here as well as by the middleware."""
    expected = auth_policy.AUTH_TOKEN or auth_policy.ADMIN_AUTH_TOKEN
    if not expected:
        raise HTTPException(503, "Intent signal review is not configured on this backend")
    if not auth_policy.check_bearer_token(request.headers.get("authorization"), token=expected):
        raise HTTPException(401, "Invalid or missing authorization token", headers={"WWW-Authenticate": "Bearer"})


router = APIRouter(prefix=PREFIX, tags=["intent-signals"], dependencies=[Depends(require_owner_token)])


class Sighting(BaseModel):
    conversation_id: str
    utterance_ids: List[str] = Field(default_factory=list)
    context_note: Optional[str] = None
    sighted_at: Optional[datetime] = None


class Signal(BaseModel):
    id: str
    conversation_id: str
    conversation_name: Optional[str] = None
    raw_text: str
    context_window: str
    speaker_id: str
    source_utterance_ids: List[str] = Field(default_factory=list)
    status: str
    emerged_at: Optional[datetime] = None
    detection_confidence: Optional[float] = None
    human_reviewed: bool = False
    human_review_note: Optional[str] = None
    sightings: List[Sighting] = Field(default_factory=list)


class SignalList(BaseModel):
    count: int
    items: List[Signal]


class Review(BaseModel):
    status: Literal["ready", "abandoned"]
    human_review_note: Optional[str] = Field(default=None, max_length=MAX_NOTE)


class SignalNotFound(Exception):
    """Missing, or on a conversation the owner does not have."""


class ReviewConflict(Exception):
    """A formalized signal is never reclassified."""


def parse_statuses(value: Optional[str]) -> Optional[List[str]]:
    """None means every status; an unknown status is refused, never ignored."""
    if value is None or not value.strip():
        return list(DEFAULT_STATUSES)
    if value.strip().lower() == "all":
        return None
    statuses = [item.strip().lower() for item in value.split(",") if item.strip()]
    unknown = sorted(set(statuses) - STATUSES)
    if unknown:
        raise HTTPException(422, f"Unknown intent signal status: {', '.join(unknown)}")
    return statuses or list(DEFAULT_STATUSES)


def owned_conversations():
    """Ids of the owner's conversations that are not deleted."""
    return select(Conversation.id).where(*owner_predicates())


def owner_predicates():
    return (Conversation.owner_id == get_current_owner_id(), Conversation.deleted_at.is_(None))


def _ids(values) -> List[str]:
    return [str(value) for value in (values or []) if value]


def serialize(signal, name: Optional[str], sightings) -> Signal:
    """Only the owner's own, non-deleted sightings are returned. The denormalized
    `sighting_count`, `last_sighted_at` and `salience` can include sightings on
    conversations the owner no longer has, so they are neither returned nor used to sort."""
    return Signal(
        id=str(signal.id), conversation_id=str(signal.conversation_id), conversation_name=name,
        raw_text=signal.raw_text, context_window=signal.context_window, speaker_id=signal.speaker_id,
        source_utterance_ids=_ids(signal.source_utterance_ids), status=signal.status, emerged_at=signal.emerged_at,
        detection_confidence=signal.detection_confidence,
        human_reviewed=bool(signal.human_reviewed), human_review_note=signal.human_review_note,
        sightings=[Sighting(conversation_id=str(s.conversation_id), utterance_ids=_ids(s.utterance_ids),
                            context_note=s.context_note, sighted_at=s.sighted_at) for s in sightings],
    )


async def _sightings(db: AsyncSession, signal_ids) -> Dict[uuid.UUID, list]:
    grouped: Dict[uuid.UUID, list] = defaultdict(list)
    if not signal_ids:
        return grouped
    rows = await db.execute(select(IntentSignalSighting).where(
        IntentSignalSighting.intent_signal_id.in_(signal_ids),
        IntentSignalSighting.conversation_id.in_(owned_conversations()),
    ).order_by(desc(IntentSignalSighting.sighted_at)))
    for sighting in rows.scalars().all():
        grouped[sighting.intent_signal_id].append(sighting)
    return grouped


def list_query(statuses: Optional[List[str]], limit: int):
    query = (select(IntentSignal, Conversation.conversation_name)
             .join(Conversation, Conversation.id == IntentSignal.conversation_id)
             .where(IntentSignal.conversation_id.in_(owned_conversations()))
             .order_by(desc(IntentSignal.emerged_at), IntentSignal.id)
             .limit(limit))
    return query if statuses is None else query.where(IntentSignal.status.in_(statuses))


async def list_signals(db: AsyncSession, statuses: Optional[List[str]], limit: int) -> SignalList:
    rows = (await db.execute(list_query(statuses, limit))).all()
    grouped = await _sightings(db, [signal.id for signal, _ in rows])
    items = [serialize(signal, name, grouped.get(signal.id, [])) for signal, name in rows]
    return SignalList(count=len(items), items=items)


async def review_signal(db: AsyncSession, signal_id: uuid.UUID, review: Review, note_given: bool) -> Signal:
    """Locks the signal and its conversation together, so a concurrent delete, owner
    change or formalization either commits first (and is seen here) or waits for this.
    Any failure before the commit rolls the transaction back explicitly."""
    try:
        row = (await db.execute(select(IntentSignal, Conversation.conversation_name)
                                .join(Conversation, Conversation.id == IntentSignal.conversation_id)
                                .where(IntentSignal.id == signal_id, *owner_predicates())
                                .with_for_update(of=(Conversation, IntentSignal)))).first()
        if row is None:
            raise SignalNotFound()
        signal, name = row
        if signal.status == "formalized":
            raise ReviewConflict("A formalized intent signal cannot be reclassified.")
        prior = signal.status
        signal.status = review.status
        signal.human_reviewed = True
        signal.updated_at = datetime.now(timezone.utc)
        if note_given:
            signal.human_review_note = (review.human_review_note or "").strip() or None
        # Built before the commit, so a failure reading sightings or serializing is rolled back
        # rather than reported as a failure after the review was saved.
        grouped = await _sightings(db, [signal.id])
        reply = serialize(signal, name, grouped.get(signal.id, []))
        await db.commit()
    except BaseException:
        await db.rollback()
        raise
    logger.info("[intent-signals] reviewed %s: %s -> %s", reply.id, prior, review.status)
    return reply


@router.get("", response_model=SignalList)
async def get_signals(status: Optional[str] = Query(None), limit: int = Query(50, ge=1, le=200),
                      db: AsyncSession = Depends(get_async_session)):
    statuses = parse_statuses(status)
    try:
        return await list_signals(db, statuses, limit)
    except Exception as exc:  # noqa: BLE001 - reported without detail
        # Only the error class: database and validation errors can carry quotes or notes.
        logger.error("[intent-signals] list failed: %s", type(exc).__name__)
        raise HTTPException(500, "Intent signal lookup failed") from None


@router.patch("/{signal_id}", response_model=Signal)
async def patch_signal(signal_id: uuid.UUID, body: Review, db: AsyncSession = Depends(get_async_session)):
    try:
        return await review_signal(db, signal_id, body, "human_review_note" in body.model_fields_set)
    except SignalNotFound as exc:
        raise HTTPException(404, "Intent signal not found") from exc
    except ReviewConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except Exception as exc:  # noqa: BLE001 - reported without detail
        logger.error("[intent-signals] review failed for %s: %s", signal_id, type(exc).__name__)
        raise HTTPException(500, "Intent signal review failed") from None
