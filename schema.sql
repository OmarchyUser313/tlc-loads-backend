-- TLC Loads v3 local/remote D1 schema. No secrets, no wallet keys, no banking data.
CREATE TABLE IF NOT EXISTS posts (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  origin            TEXT NOT NULL,
  dest              TEXT NOT NULL,
  miles             INTEGER,
  equipment         TEXT,
  weight            TEXT,
  rate              INTEGER NOT NULL,
  pickup_window     TEXT NOT NULL,
  poster_contact    TEXT,
  terms             TEXT NOT NULL DEFAULT 'net30',
  status            TEXT NOT NULL DEFAULT 'open',
  moderation_flag   INTEGER NOT NULL DEFAULT 0,
  escrow_approved    INTEGER NOT NULL DEFAULT 0,
  escrow_approved_by TEXT,
  escrow_approved_at TEXT,
  deposit_state     TEXT NOT NULL DEFAULT 'none',
  origin_poster     TEXT,
  board_poster      TEXT,
  rate_note         TEXT,
  created_at        TEXT NOT NULL DEFAULT (datetime('now')),
  -- v5 (migrations/0012_v5_loadboard.sql): additive load-board fields.
  commodity         TEXT,
  notes             TEXT,
  broker_phone      TEXT,
  broker_email      TEXT,
  truck_length      TEXT,
  source_ref        TEXT,
  manage_token_hash TEXT,
  views_count       INTEGER NOT NULL DEFAULT 0,
  contact_clicks    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_posts_status_created ON posts(status, created_at);
CREATE INDEX IF NOT EXISTS idx_posts_escrow_approved ON posts(status, escrow_approved);
CREATE INDEX IF NOT EXISTS idx_posts_deposit_state ON posts(deposit_state);
CREATE INDEX IF NOT EXISTS idx_posts_manage_token
  ON posts(manage_token_hash) WHERE manage_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_posts_status_created_v5
  ON posts(status, created_at DESC);

CREATE TABLE IF NOT EXISTS rate_limits (
  ip       TEXT NOT NULL,
  bucket   INTEGER NOT NULL,
  count    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (ip, bucket)
);

CREATE TABLE IF NOT EXISTS reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  load_id     INTEGER NOT NULL,
  reason      TEXT,
  reporter_ip TEXT,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Audit trail for every invoice created and every settlement observed.
CREATE TABLE IF NOT EXISTS btc_payments (
  id          TEXT PRIMARY KEY,
  load_id     INTEGER,
  provider    TEXT NOT NULL,
  amount_sats INTEGER NOT NULL,
  invoice     TEXT,
  hash        TEXT,
  address     TEXT,
  status      TEXT NOT NULL DEFAULT 'pending',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  settled_at  TEXT,
  txid        TEXT,
  raw         TEXT
);
CREATE INDEX IF NOT EXISTS idx_btc_payments_created ON btc_payments(created_at);

-- Escrow: preimage is server-only. The browser never receives it.
CREATE TABLE IF NOT EXISTS escrow (
  id            TEXT PRIMARY KEY,
  load_id       INTEGER,
  payment_hash  TEXT,
  bolt11        TEXT,
  amount_sats   INTEGER NOT NULL,
  state         TEXT NOT NULL DEFAULT 'created',
  cltv_expiry   INTEGER,
  preimage      TEXT,
  created_at    TEXT NOT NULL DEFAULT (datetime('now')),
  funded_at     TEXT,
  released_at   TEXT,
  approver      TEXT,
  release_note  TEXT,
  -- earlier revision Phase 1: on-chain escrow metadata (additive; no key material in D1)
  rail             TEXT NOT NULL DEFAULT 'lightning',
  carrier_address  TEXT,
  return_address   TEXT,
  change_address   TEXT,
  onchain_txid     TEXT
);
CREATE INDEX IF NOT EXISTS idx_escrow_created ON escrow(created_at);

-- Written BEFORE any settle/cancel call. No audit row, no money movement.
CREATE TABLE IF NOT EXISTS escrow_releases (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  escrow_id   TEXT NOT NULL,
  load_id     INTEGER,
  approver    TEXT NOT NULL,
  decision    TEXT NOT NULL,
  note        TEXT,
  consumed    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- earlier revision: refundable deposit. Records the exact price used and its timestamp.
-- A human refunds by hand; this code never sends a payment.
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

-- earlier revision: auto-release on verified broker POD approval (additive).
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
  outcome      TEXT,
  rail         TEXT NOT NULL DEFAULT 'lightning'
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
INSERT OR IGNORE INTO auto_release_config (key, value) VALUES ('onchain_release_enabled', 'false');

-- earlier revision (PREVIEW): paid ad orders + paid load boost. Additive only.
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
-- Applied via migrations/0006_ads_boost.sql on preview; columns guarded there:
--   btc_payments.kind TEXT  (boost marker)
--   posts.boosted_until TEXT (boost expiry)
-- earlier revision/36 (PREVIEW): read-only USDC-on-Base receive watcher. Additive only.
-- Applied via migrations/0007_usdc_quotes.sql + 0008_usdc_quote_amount.sql on preview.
-- NEVER applied to production as part of these briefs. No keys, no wallet, no money.
CREATE TABLE IF NOT EXISTS usdc_quotes (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT NOT NULL,               -- 'ad' | 'boost'
  ref_id       TEXT NOT NULL,               -- ad_orders.id or btc_payments.id
  usd          TEXT NOT NULL,               -- exact decimal string, never a float
  amount_units INTEGER NOT NULL,            -- integer micro-USDC, exact match only
  start_block  INTEGER NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending',
  tx_hash      TEXT,
  log_index    INTEGER,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at      TEXT,
  -- earlier revision: which two independent sources agreed ('primary+watcher' / 'primary+public-N')
  sources      TEXT,
  UNIQUE(tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_usdc_quotes_status ON usdc_quotes(status);
CREATE INDEX IF NOT EXISTS idx_usdc_quotes_ref    ON usdc_quotes(kind, ref_id);
-- earlier revision fix 1: at most ONE open quote may carry a given exact amount.
CREATE UNIQUE INDEX IF NOT EXISTS idx_usdc_quotes_pending_amount
  ON usdc_quotes(amount_units) WHERE status='pending';

-- earlier revision (PREVIEW): second-source sightings reported by the external watcher.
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

-- earlier revision (PREVIEW, additive): watcher-reported transfers that matched no open
-- quote. A human sees late/over/under/duplicate money without a public-RPC scan.
-- Applied via migrations/0010_brief38_unmatched.sql on preview ONLY.
-- No keys, no wallet, no money.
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

-- earlier revision (observed-route re-issue, PREVIEW, additive): HMAC-signed watcher
-- observations. Applied via migrations/0011_usdc_observations.sql on preview.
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

-- v5 load board (migrations/0012_v5_loadboard.sql). Additive only.
-- A carrier can join the dispatch list; no COI, factoring or banking data is
-- accepted or stored by these tables.
CREATE TABLE IF NOT EXISTS carriers (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  company      TEXT NOT NULL,
  equipment    TEXT NOT NULL,
  lanes        TEXT,
  contact      TEXT NOT NULL,
  mc_dot       TEXT NOT NULL,
  home_base    TEXT,
  truck_length TEXT,
  max_weight   TEXT,
  status       TEXT NOT NULL DEFAULT 'new',
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_carriers_status_created
  ON carriers(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_carriers_created
  ON carriers(created_at DESC);

CREATE TABLE IF NOT EXISTS dispatch_requests (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  load_id      INTEGER NOT NULL,
  carrier_name TEXT NOT NULL,
  contact      TEXT NOT NULL,
  mc_dot       TEXT,
  equipment    TEXT,
  notes        TEXT,
  status       TEXT NOT NULL DEFAULT 'new',
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_status_created
  ON dispatch_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_load
  ON dispatch_requests(load_id);
