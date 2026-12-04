-- TLC Loads earlier revision (PREVIEW ONLY) — the reviewer finding 1. Additive, reversible.
-- Preview D1 already has 0007 applied (no rows at time of writing), so this
-- partial UNIQUE index can be added in place. Refuses to be created silently on
-- duplicates: SQLite fails the CREATE if two pending quotes share an amount.
-- Production: NEVER applied by this brief.
CREATE UNIQUE INDEX IF NOT EXISTS idx_usdc_quotes_pending_amount
  ON usdc_quotes(amount_units) WHERE status='pending';
