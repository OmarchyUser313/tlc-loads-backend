-- TLC Loads earlier revision (observed-route re-issue), PREVIEW ONLY. Additive.
-- Signed watcher observations. One on-chain Transfer may be recorded once.
CREATE TABLE IF NOT EXISTS usdc_observations (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  quote_id     INTEGER NOT NULL,
  amount_units INTEGER NOT NULL,
  tx_hash      TEXT NOT NULL,
  log_index    INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_usdc_observations_quote
  ON usdc_observations(quote_id);
