-- 0012_v5_loadboard.sql — TLC Loads v5 load board backend (ADDITIVE ONLY).
--
-- Adds the fields the v5 board needs to a live posts table, plus two new
-- tables. Every statement is additive: no DROP, no DELETE, no UPDATE, no
-- table rebuild. Safe to run on production D1 with existing rows; new columns
-- are nullable or have defaults, so every legacy row stays readable as-is.
--
-- No wallet keys, no banking data, no COI data anywhere in this schema.

-- 1) posts: real broker contact + dock notes + ref + manage token + counters.
ALTER TABLE posts ADD COLUMN commodity       TEXT;
ALTER TABLE posts ADD COLUMN notes           TEXT;
ALTER TABLE posts ADD COLUMN broker_phone    TEXT;
ALTER TABLE posts ADD COLUMN broker_email    TEXT;
ALTER TABLE posts ADD COLUMN truck_length    TEXT;
ALTER TABLE posts ADD COLUMN source_ref      TEXT;
ALTER TABLE posts ADD COLUMN manage_token_hash TEXT;
ALTER TABLE posts ADD COLUMN views_count     INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN contact_clicks  INTEGER NOT NULL DEFAULT 0;

-- 2) carriers: a carrier can be added to the dispatch list in one form.
-- Deliberately stores NO COI, NO factoring credentials, NO banking details.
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

-- 3) dispatch_requests: one-tap "dispatch this load"; operator terms apply.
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

-- 4) Indexes only. Partial index keeps the token lookup small and cheap.
CREATE INDEX IF NOT EXISTS idx_posts_manage_token
  ON posts(manage_token_hash) WHERE manage_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_posts_status_created_v5
  ON posts(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_carriers_status_created
  ON carriers(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_carriers_created
  ON carriers(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_status_created
  ON dispatch_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dispatch_requests_load
  ON dispatch_requests(load_id);
