-- TLC Loads earlier revision (PREVIEW ONLY) — additive. No keys, no wallet, no money.
-- NEVER applied to production as part of this brief.
-- 1) Record which two independent sources agreed on a paid quote.
ALTER TABLE usdc_quotes ADD COLUMN sources TEXT;
-- 2) Watcher-reported USDC transfers that matched no open quote, so a human
--    can see late/over/under/duplicate money without a 429ing public scan.
CREATE TABLE IF NOT EXISTS usdc_unmatched_transfers (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_hash       TEXT NOT NULL,
  log_index     INTEGER NOT NULL,
  block_number  INTEGER NOT NULL,
  amount_units  TEXT NOT NULL,
  seen_at       TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_usdc_unmatched_seen
  ON usdc_unmatched_transfers(block_number);
