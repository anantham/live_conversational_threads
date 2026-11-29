-- Unified shared USD spending cap ledger (replaces or complements fixed minute/attempt caps).
-- Rows reserve worst-case USD before a shared provider call and settle to actual_usd on completion.
CREATE TABLE IF NOT EXISTS lct_shared_budget_ledger (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('map', 'stt')),
  provider TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  reserved_usd REAL NOT NULL CHECK (reserved_usd >= 0),
  actual_usd REAL CHECK (actual_usd IS NULL OR actual_usd >= 0),
  settled_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_lct_shared_budget_created
  ON lct_shared_budget_ledger(created_at);
