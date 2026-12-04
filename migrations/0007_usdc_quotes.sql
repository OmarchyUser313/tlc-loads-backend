-- TLC Loads earlier revision (PREVIEW ONLY) — USDC-on-Base receive watcher. Additive.
-- Applied to a local/staging preview before deploy.
-- NEVER applied to production as part of this brief. No keys, no wallet, no money.
CREATE TABLE IF NOT EXISTS usdc_quotes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT NOT NULL,               -- 'ad' | 'boost'
  ref_id       TEXT NOT NULL,               -- ad_orders.id or btc_payments.id
  usd          TEXT NOT NULL,               -- exact decimal string, never a float
  amount_units INTEGER NOT NULL,            -- integer micro-USDC (exact match only)
  start_block  INTEGER NOT NULL,            -- Base block at quote creation
  status       TEXT NOT NULL DEFAULT 'pending', -- pending | paid | expired
  tx_hash      TEXT,
  log_index    INTEGER,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at      TEXT,
  -- One on-chain transfer may satisfy ONE quote only. NULLs are not unique in
  -- SQLite, so pending quotes (NULL tx_hash/log_index) are unaffected.
  UNIQUE(tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_usdc_quotes_status ON usdc_quotes(status);
CREATE INDEX IF NOT EXISTS idx_usdc_quotes_ref    ON usdc_quotes(kind, ref_id);

-- earlier revision fix 1: no two OPEN quotes may share an exact amount. Partial index:
-- once a quote is paid/expired its amount is free to be reused by a new quote.
CREATE UNIQUE INDEX IF NOT EXISTS idx_usdc_quotes_pending_amount
  ON usdc_quotes(amount_units) WHERE status='pending';
