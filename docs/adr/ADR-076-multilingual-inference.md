# ADR-076 — M5 speech languages and map providers

17 December 2026 · Proposed in draft #344. Mixed-provider failure handling needs review.

## Context and decision in the draft

Speech, mapping and library export have different inputs and permissions.
Pairing a Mac should not select every service it offers. Preserve the
[existing provider order](2026-11-30-m5-first-on-the-tailnet.md) and let the
person choose the speech language and map destination separately.

| Choice | Input and destination | What to verify |
| --- | --- | --- |
| English live speech | Audio slices to the configured M5 speech URL, normally port 5443, using its own speech credential | The M5 speech probe succeeds. A paired library alone cannot establish this. |
| Malayalam / Manglish | With M5 live speech selected, send slices to the TalkMap bridge with `language=ml` and its own bridge token | SraVaani readiness and actual words. The initial plan disables voice samples on this route. |
| M5 Ollama | Text, instructions and task context via the bridge to local Ollama | Check model availability, map validation and source references. |
| Library export | A deliberate send after Stop | See [ADR-075](ADR-075-shared-library-export.md). |

## Consequences

- The speech default depends on the ordinary M5 endpoint answering or on a
  selected order. A bridge connection alone may leave the language picker hidden.
  The live plan can allow Soniox fallback when named and agreed. Review that
  choice separately from map providers.
- Map consent identifies M5 Ollama by bridge origin. The browser splits mixed
  orders into M5 requests and groups of cloud routes. The M5 token belongs only
  on the direct bridge request. A local-only map order avoids cloud map fallback.
- An order with cloud providers can send words to them. In
  [openRouterClient.js](../../lct_app/src/services/cloud/openRouterClient.js)
  the mixed-order loop advances on errors other than cancellation, including a
  lost reply. A provider may already have received the words. This differs from
  the cloud-only uncertainty rule. Resolve that distinction before release.
- Keeping all speech on the older endpoint would avoid a second credential
  but leave the bridge’s language selector unused. Forcing every operation
  through TalkMap would change existing English recording and import behavior.

## Acceptance still needed

Test a rejected token, unavailable model, cloud fallback with a simulated lost
response, cancellation and origin changes. Check both in-tab resume and reopening
a saved pause. The latter rebuilds the speech plan with the ordinary M5 URL and
credential in [SitesNewConversation](../../lct_app/src/pages/SitesNewConversation.jsx).
Do not assume the original language survives a reload. Verify destination,
consent and actual transcription before relying on that path. See the
[resume decision](2026-11-30-pause-on-leave-and-resume.md) and [iPad guide](../IPAD_SETUP.md).

## 2026-12-18 amendment · Consent on retries

Mixed map orders now advance only after explicit provider refusals with
HTTP 401, 403, 404 or 429. A timeout, malformed response or lost reply
stops the order. This applies to maps, epistemic extraction and claim checks.
Save the Malayalam selection with a new recording. Resolve the current
bridge on reopen, ask before a new destination, and never archive the token.
