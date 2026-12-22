# ADR-075 — Explicit recording export to a shared M5 library

17 December 2026 · Proposed in draft #344. Replaces the automatic upload in the first draft.

## Why a separate action

A person can permit live transcription, retain a recording in this browser or
work in Ephemeral mode without intending to give other library users a copy.
The first implementation sent recordings on Stop whenever a token was saved.
That contradicted the [retention decision](2026-10-16-local-conversation-retention.md).
A global sync switch would still obscure the recipient at the point of sharing.

## Decision in the draft

After Stop, **More options → Files & export** offers a single send to the
displayed origin. The label lists the contents. Audio and recording details
always travel together. A matching map bundle adds transcript and map. Later
edits do not propagate. Starting, stopping, reopening, changing credentials
or completing a map never initiates an export. This applies to both retention modes.

The Mac owns the shared copy. Anyone with library access can open it. Rename
and Move to Trash affect that copy for other users. Removing a browser token,
deleting a browser copy or signing out does not recall it. Opening a library
item loads its artifact and tries to fetch available audio separately. Seeing
the map gives no assurance that audio loaded.

## Recovery contract

| Last known state | What the browser may do |
| --- | --- |
| Incomplete capture or failed join | Send nothing. Keep the separate parts. Multiple segments require a complete WebM/Opus remux. |
| Unauthenticated or wrong destination | Stop before posting any recording data. |
| Session POST issued without a matching receipt | Warn that a copy may exist. Block a repeat POST for this export. Inspect the library. |
| Matching session ID, audio unconfirmed | Offer **Retry audio only** against that ID. A repeat session POST could replace someone’s edits. |
| Matching audio ID and byte count | Report sent. Check playback separately. A byte count does not validate the media. |

The two writes are not atomic. Cancellation cannot undo a write already received.
The mounted recording page keeps confirmed receipts by destination and recording
ID through changes in credentials. Reloading loses this retry state. There is no
cross-device conflict resolution or durable exactly-once guarantee. Check the Mac
before a fresh attempt, including after a timeout or a reload.

## Acceptance

Exercise both storage choices, mismatched IDs, partial replies, late cancellation,
a failed join and audio-only retry. On a real tablet play the beginning and end
of a paused and resumed sample. A safe refusal protects the recording but does
not count as successful playback. See [test intent](../../tests/intent/recording-consent-once.md)
and the [API contract](../TALKMAP_BRIDGE_API.md).

## 2026-12-18 amendment · Body size

Refuse export before either write if the session JSON or the assembled
audio exceeds the 64 MiB request completion threshold in SiteSyncService.
Keep the original on the device and offer download. This check applies to
the Site export flow and does not change the receiver.

## 2026-12-18 clarification · Reopening and library selection

Reopening a completed recording in this browser offers neither Send nor
Retry audio only. The retry requires the original open recording page.
If that page is gone, inspect the Mac copy and keep the local download.
The browser does not persist a new record of who received the export.
Browse stays on its selected origin even when a second local library is
available and the selected bridge is offline or requires a token.
