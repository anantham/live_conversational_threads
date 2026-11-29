# Sites shared USD budget — test intent (2026-11-29)

Covers `lct_app/sites/sharedBudget.js`, its use in the map and live-transcription routes, the status and
health routes, and the browser's reading of them. Tests: `sharedBudget.test.js` (the ledger on real SQLite),
`sitesSharedBudgetWorker.test.js` (the real Worker on fully migrated SQLite), `sharedBudgetClient.test.js`,
one case in `glanceDetailPipeline.test.js` and one in `SitesCostDashboard.test.jsx`. Synthetic sources and
keys only; no provider is contacted.

- No amount set means no budget. A setting that cannot be read, or a missing ledger table, refuses site-key
  calls; it never switches the cap off.
- A request the budget refuses costs nothing else: no attempt or session is counted, no slot is held and no
  provider is called. A request refused later, before any provider call, gives its reservation back.
- Only site-key calls reach the ledger. A call a visitor's own key paid for records nothing, and a provider
  order that also holds their key goes on with it when the budget is used up.
- A reservation ends at the reported cost, at zero when no site-key call could have been billed, and stays
  whole when the outcome is uncertain. A settle that fails is logged.
- A reservation that fills the cap exactly is admitted; binary rounding never refuses a decimal amount.
- Status and health apply the reservation's own test. Map capacity and the shared budget are reported apart.
- The browser tells a budget refusal from the attempt limit, does not retry it, and lets an audio import go
  on to the next provider the visitor agreed to.
