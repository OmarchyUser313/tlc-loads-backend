-- earlier revision: auto-release on VERIFIED broker POD approval. ADDITIVE ONLY.
-- No payment code, no refund code. The approval token is stored HASHED and is
-- single-use; it expires 7 days after the load posts. Cap and kill switch are
-- config VALUES (default cap 2000 USD, auto-release enabled), never hardcoded
-- surprises in the request path.

CREATE TABLE IF NOT EXISTS pod_documents (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  load_id         INTEGER NOT NULL,
  escrow_id       TEXT NOT NULL,
  broker          TEXT,
  broker_email    TEXT,
  pod_reference   TEXT,
  rate            INTEGER,
  pickup_window   TEXT,
  delivery_window TEXT,
  created_at      TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pod_documents_load ON pod_documents(load_id, escrow_id);

CREATE TABLE IF NOT EXISTS approval_tokens (
  token_hash   TEXT PRIMARY KEY,
  load_id      INTEGER NOT NULL,
  escrow_id    TEXT NOT NULL,
  broker_email TEXT,
  pod_id       INTEGER,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at   TEXT NOT NULL,
  consumed     INTEGER NOT NULL DEFAULT 0,
  consumed_at  TEXT,
  outcome      TEXT
);

CREATE TABLE IF NOT EXISTS auto_release_audit (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  load_id             INTEGER NOT NULL,
  escrow_id           TEXT NOT NULL,
  broker              TEXT,
  broker_channel      TEXT NOT NULL,
  token_hash          TEXT NOT NULL,
  carrier_amount_sats INTEGER,
  carrier_amount_usd  REAL,
  deposit_amount_sats INTEGER,
  total_amount_usd    REAL,
  cap_usd             REAL,
  pod_reference       TEXT,
  release_state       TEXT,
  deposit_disposition TEXT,
  created_at          TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_auto_release_audit_token ON auto_release_audit(token_hash);

-- D1 outbox consumed by the external poller: one board line + one email to the operator.
CREATE TABLE IF NOT EXISTS auto_release_alerts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  audit_id   INTEGER NOT NULL,
  line       TEXT NOT NULL,
  delivered  INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS auto_release_config (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT OR IGNORE INTO auto_release_config (key, value) VALUES ('auto_release_enabled', 'true');
INSERT OR IGNORE INTO auto_release_config (key, value) VALUES ('auto_release_cap_usd', '2000');
