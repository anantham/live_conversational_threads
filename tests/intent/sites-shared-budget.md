# Sites shared USD budget — test intent (2026-11-29)

Covers `lct_app/sites/sharedBudget.js`, its use in the map and live-transcription routes, the status and
health routes, and the browser's reading of them. Tests: `sharedBudget.test.js` (the ledger on real SQLite),
`sitesSharedBudgetWorker.test.js` and `sitesSharedBudgetEdges.test.js` (the real Worker on fully migrated
SQLite; the second holds the cases two rounds of source mutation showed were missing),
`sharedBudgetClient.test.js`, and cases in `glanceDetailPipeline.test.js` and `SitesCostDashboard.test.jsx`.
Synthetic sources and keys only; no provider is contacted. Each test file's header lists its groups.

- No amount set means no budget. A setting that cannot be read, or a missing ledger table, refuses site-key
  calls; it never switches the cap off.
- A request the budget refuses costs nothing else: no attempt or session is counted, no slot is held and no
  provider is called. A request refused later, before any provider call, gives its reservation back.
- Only site-key calls reach the ledger, and a reservation exists only from the moment a site-key call is about
  to be made. While a visitor's own key is working, an order that also lists the site key holds nothing; if
  their key answers, the ledger is untouched. When the budget cannot cover the site key, the order goes on
  with their own keys.
- An order that can reach the site key is admitted at the site key's pacing, whichever route is first.
- A map request's reservation ends at the reported cost (never below it), at zero when no site-key call could
  have been billed, and stays whole when the outcome is uncertain. A settle that fails is logged.
- A reservation that fills the cap exactly is admitted; binary rounding never refuses a decimal amount.
- A budget held by map calls still in progress is "busy" (try again), not "reached". A reservation that can no
  longer be running counts as spent.
- Status and health apply the reservation's own rule to the smallest request that starts a map, built as a
  real request is, so they say yes exactly when that request would be admitted. Map capacity and the shared
  budget are reported apart; a budget that cannot be read is "paused", not "unreachable".
- The browser tells a budget refusal from the attempt limit, retries only "busy", and lets an audio import go
  on to the next provider the visitor agreed to.
- Storage faults fail closed and are logged: a reservation that cannot be written refuses the call (and, with
  the visitor's own key first, closes the site key for that request); a refusal whose wording cannot be read
  stays a refusal; a reservation is given back when the attempt or session cannot be written after it.
- The amount reserved is the estimate for the request actually sent with the site key (its characters and its
  output cap) or for a session of the configured length, for the OpenRouter, Gemini and Anthropic site keys,
  on the plain and the streamed route. The rolling window is one window for all of them.
- A reported cost includes the provider's charge that OpenRouter reports beside its fee.

Not covered by a test: a transcription request cancelled after its session row is written and before Soniox
is asked keeps its reservation (the map route settles the matching case to zero).

## What the pages say and do (review rounds 8 and 9)

Tests: `sharedBudgetClient.test.js`, `glanceDetailPipeline.test.js`, `RecordingConversationMap.budget.test.jsx`,
`SitesTranscriptImport.budget.test.jsx`, `ConversationServiceStatus.test.jsx`,
`SitesNewConversation.mapIndicator.test.jsx`, `SitesNewConversation.sessionRefusal.test.jsx`,
`recordingSession.test.js` and `cloudConversationSession.test.js`. The real pages and clients run; the Worker
is a fetch stub that answers with the documented shapes.

- `budget_busy` (other shared requests in progress hold part of the budget) is wait and try again, never "the
  budget has been reached". It has its own code and sentence, the map pipeline requeues it like an admission
  refusal, and an audio import may go on to the next provider. The code is read only on status 429.
- A page that disables its button says why. The shared budget is named only when it leaves the order with no
  route to use; otherwise the capacity sentence stays. The personal-key sentence needs the Site's own word
  that it accepts personal keys.
- Status tests the smallest request, so it can say yes for a request the budget then refuses. After such a
  refusal the map panel and the transcript-import panel stop inviting the same call until setup is checked
  again. `budget_busy` and an admission refusal do not do this. On the import panel the refusal is matched
  on what the order contains, so a re-read of saved keys during the run does not lose it.
- A click the shared budget refuses, for good or for now, is not counted as an attempt by the map panel. A
  click the Worker's admission refused, or a provider failure, still is.
- On the live recording page a refused session says why (the budget, a pause, a hold, sign-in). A Resume can
  be refused after earlier audio was sent, so these sentences speak only of the refused attempt. Anything
  that is not the session client's own sentence stays "Recording authorization failed."
- Health `capacity: "paused"` is its own indicator state: "Paused", never "Not reachable", and the page then
  offers audio only. One budget covers maps and live transcription, so the map sentences for a limit or a
  pause promise audio recording only, never a transcript.
- With the Site's key first and the visitor's own key later, a used-up or paused budget reads "Map making:
  Available with your key" only when the order's own status confirms it. At the attempt limit, on a Site
  that does not accept personal keys, or when that status cannot be read, the indicator keeps describing
  the Site's key.
- A map from a run that stopped early is not offered for publishing, whatever is on screen: "Check again"
  clears the stopped run's alert, and publishing follows how the run ended, not the alert.
