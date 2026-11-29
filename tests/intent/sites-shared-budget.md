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
