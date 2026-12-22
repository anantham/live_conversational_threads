# Intent signals review on the Site (2026-12-22, ADR-013 amendment)

- Owner-only. The Worker's `/api/cloud/owner` says yes only when an owner is configured and the
  verified identity equals it; anyone else (signed out, other account, no owner configured) gets no.
- A non-owner sees a closed page; no request goes to the backend and no token is asked for.
- The owner's token is stored encrypted in the browser, bound to the one build-time backend origin
  (`https://<machine>.<trusted tailnet>.ts.net`, no path); any other origin cannot store or use it,
  and it never goes to the Site Worker (not even the provider check).
- The backend refuses without a configured token (503) and with a wrong one (401), before reading;
  reads and reviews are limited to the owner's non-deleted conversations.
- Review changes only status (ready or abandoned), human_reviewed and an optional note; the detected
  text and its source anchors never change; formalized signals are refused (409).
- Unknown filters and malformed replies fail loudly with a message, never as an empty list.
