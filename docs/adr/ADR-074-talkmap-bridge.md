# ADR-074 — TalkMap as the M5 gateway for the Site

17 December 2026 · Proposed in [draft #344](https://github.com/anantham/live_conversational_threads/pull/344). Device acceptance pending.

## Context

An iPad running the Site needs access to a Mac’s saved sessions, models and
speech engines. The existing [speech probe](2026-11-30-m5-first-on-the-tailnet.md)
can locate a transcriber. It cannot establish who may read a recording.

## Decision in the draft

The browser contacts TalkMap directly over HTTPS on the configured tailnet.
Tailscale Serve forwards port 5449 to the Mac’s HTTP listener on 127.0.0.1:8789.
The Site Worker serves the interface. It has no role in relaying bridge requests.
English live speech still has a separate endpoint. See [ADR-076](ADR-076-multilingual-inference.md).

1. Validate the bridge **origin** before building any path. The browser accepts
   one machine label on the trusted tailnet over HTTPS, or HTTP on 127.0.0.1
   with an explicit port. The trusted suffix normally comes from the build’s
   speech URL. A suffix match does not establish which machine the user meant.
   A path beyond the root, user information, query or fragment is invalid.
2. Check the browser origin at the Mac, then require a bearer token on remote
   data requests. Health can answer without one. A 200 alone cannot establish
   pairing. The client checks the service name and authentication result.
   Authenticated probes never retry against localhost. Requests reject redirects.
3. Reuse [browser credential storage](2026-11-24-sites-provider-preferences.md).
   The bridge has one credential slot per Site origin and browser profile.
   AES-GCM protects stored bytes, but code running on that Site can use the key.
   The slot is **not bound to a particular Mac**. Remove the token before
   changing destinations. Testing a new valid address can send the saved token there.
4. A stored token lets Browse request library metadata. It confers shared access,
   including mutation and other bridge capabilities, independently of Site sign-in.
   [ADR-075](ADR-075-shared-library-export.md) governs sending a recording.

## Tradeoffs and verification

A cloud relay would add another recipient for private data. Exposing each Mac
service separately would duplicate access rules. One bridge keeps the Mac in
control, at the cost of requiring it to be awake, reachable and correctly paired.
A shared token cannot revoke just one lost device. Rotation requires re-pairing.

Test a valid origin, wrong tailnet, disallowed preview, token refusal, network
loss and credential removal. Before release review the shared token’s scope
and behavior when the address changes. See the [contract](../TALKMAP_BRIDGE_API.md)
and [tablet checklist](../IPAD_SETUP.md). No new permissions are granted by this record.

## 2026-12-18 amendment · Bind tokens to their destination

The original unbound slot above is superseded. Authenticate the normalized
origin alongside the credential ID with AES-GCM. The runtime exposes the
token only at that origin. Older unbound keys require explicit re-entry.
The slot stores one pairing. Replacing it changes the active credential.
Changing the address clears the old library view and pending reads.
