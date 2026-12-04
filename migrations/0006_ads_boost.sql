-- TLC Loads earlier revision (PREVIEW ONLY) — ad checkout + paid load boost. Additive.
-- Applied to a local/staging preview before deploy.
-- Never applied to production as part of this brief.

-- One row per first-month ad order. Prices are set server-side, never by the browser.
CREATE TABLE IF NOT EXISTS ad_orders (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  placement   TEXT NOT NULL,
  company     TEXT NOT NULL,
  category    TEXT NOT NULL,
  email       TEXT NOT NULL,
  amount_usd  INTEGER NOT NULL,
  invoice_id  TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_ad_orders_invoice ON ad_orders(invoice_id);
CREATE INDEX IF NOT EXISTS idx_ad_orders_status  ON ad_orders(status);

-- Boost marker on the existing BTC ledger. NULL for every pre-existing row.
ALTER TABLE btc_payments ADD COLUMN kind TEXT;

-- Boost expiry on a load. NULL = never boosted; a past value = expired.
ALTER TABLE posts ADD COLUMN boosted_until TEXT;
CREATE INDEX IF NOT EXISTS idx_posts_boosted_until ON posts(boosted_until);
