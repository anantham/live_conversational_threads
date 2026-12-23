# Intent signals review on the Site (2026-12-22, ADR-013 amendment)

- Owner-only. The Worker's `/api/cloud/owner` says yes only when an owner is configured and the
  verified identity equals it; anyone else (signed out, other account, no owner configured) gets no.
- A non-owner sees a closed page; no request goes to the backend and no token is asked for. A
  failed check is shown as such (retry), not as a refusal. Losing ownership while the page is open
  (re-checked on focus and before each request) drops the token and every loaded signal.
- The token is held only in page memory, never stored, and sent only to the one build-time backend
  origin (`https://<machine>.<trusted tailnet>.ts.net`, no path), never to the Site Worker.
- A later reply for an earlier filter never replaces the current one.
- The backend refuses without a configured token (503) and with a wrong one (401), before reading;
  reads, sightings and reviews are limited to the owner's non-deleted conversations (real
  PostgreSQL test); a refused review changes no row; a failure before commit persists nothing.
- Review changes only status (ready or abandoned), human_reviewed and an optional note; the detected
  text and its source anchors never change; formalized signals are refused (409).
- Unknown filters and malformed replies fail loudly with a message, never as an empty list.
