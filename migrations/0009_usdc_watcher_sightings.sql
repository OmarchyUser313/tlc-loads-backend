-- TLC Loads earlier revision (PREVIEW ONLY) — external watcher sightings. Additive.
-- A watcher report is a SECOND source, not a payment verdict. Sightings are
-- combined with the site's keyed-RPC read before a quote may be marked paid.
-- NEVER applied to production as part of this brief. No keys, no money.
CREATE TABLE IF NOT EXISTS usdc_watcher_sightings (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  quote_id      INTEGER NOT NULL,
  tx_hash       TEXT NOT NULL,
  log_index     INTEGER NOT NULL,
  block_number  INTEGER NOT NULL,
  amount_units  TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(quote_id, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_usdc_watcher_sightings_quote
  ON usdc_watcher_sightings(quote_id);
