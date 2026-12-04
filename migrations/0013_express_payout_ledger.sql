-- earlier revision — append-only Express Payout ledger (LOCAL MIGRATION FILE ONLY).
-- NOT applied to any remote/preview/production D1 automatically.
-- Integer cents only. No money movement here; no on-rail dispatch-fee deduction.
CREATE TABLE IF NOT EXISTS express_split_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  escrow_id TEXT NOT NULL,
  load_id TEXT NOT NULL,
  gross_cents INTEGER NOT NULL CHECK (gross_cents > 0),
  express_fee_cents INTEGER NOT NULL CHECK (express_fee_cents >= 200 AND express_fee_cents <= 5000),
  carrier_net_cents INTEGER NOT NULL CHECK (carrier_net_cents > 0),
  dispatch_invoice_ref TEXT,
  network_fee_cents INTEGER NOT NULL DEFAULT 0 CHECK (network_fee_cents >= 0),
  rail TEXT NOT NULL DEFAULT 'btc',
  txid_or_settle_index TEXT,
  approver TEXT NOT NULL,
  created_at TEXT NOT NULL,
  event_status TEXT NOT NULL CHECK (event_status IN ('attempted','settled','failed')),
  prev_hash TEXT NOT NULL DEFAULT '',
  entry_hash TEXT NOT NULL
);

-- Atomic settlement reservation. One lock per escrow; acquired by INSERT.
-- A UNIQUE conflict means another request already owns settlement.
CREATE TABLE IF NOT EXISTS escrow_release_locks (
  escrow_id TEXT PRIMARY KEY,
  audit_id INTEGER NOT NULL,
  decision TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'in_progress' CHECK(state IN ('in_progress','settled')),
  locked_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_express_ledger_load
  ON express_split_ledger(load_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_express_ledger_escrow
  ON express_split_ledger(escrow_id, id DESC);

-- Retry-safe: many attempted/failed rows allowed, at most ONE settled row.
CREATE UNIQUE INDEX IF NOT EXISTS ux_express_ledger_settled_escrow
  ON express_split_ledger(escrow_id) WHERE event_status = 'settled';

-- Append-only: no UPDATE and no DELETE once a row exists.
CREATE TRIGGER IF NOT EXISTS express_split_ledger_no_update
BEFORE UPDATE ON express_split_ledger
BEGIN
  SELECT RAISE(ABORT, 'express_split_ledger is append-only — update refused');
END;

CREATE TRIGGER IF NOT EXISTS express_split_ledger_no_delete
BEFORE DELETE ON express_split_ledger
BEGIN
  SELECT RAISE(ABORT, 'express_split_ledger is append-only — delete refused');
END;
