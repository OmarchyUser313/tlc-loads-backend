-- earlier revision Part C: refundable escrow deposit (preview only).
-- Additive, default: no deposit. No money is ever moved by this code.
ALTER TABLE posts ADD COLUMN deposit_state TEXT NOT NULL DEFAULT 'none';
CREATE INDEX IF NOT EXISTS idx_posts_deposit_state ON posts(deposit_state);

CREATE TABLE IF NOT EXISTS deposits (
  id                TEXT PRIMARY KEY,
  load_id           INTEGER NOT NULL,
  amount_sats       INTEGER NOT NULL,
  price_usd_per_btc REAL NOT NULL,
  price_as_of       TEXT NOT NULL,
  price_source      TEXT,
  invoice_id        TEXT,
  payment_hash      TEXT,
  paid_from         TEXT,
  state             TEXT NOT NULL DEFAULT 'unpaid',
  approver          TEXT,
  decision_at       TEXT,
  note              TEXT,
  refund_amount_sats INTEGER,
  refund_from       TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at           TEXT
);
CREATE INDEX IF NOT EXISTS idx_deposits_load ON deposits(load_id);
CREATE INDEX IF NOT EXISTS idx_deposits_invoice ON deposits(invoice_id);
