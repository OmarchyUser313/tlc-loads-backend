-- 0014_route_cache.sql — additive cache for GET /api/route (Valhalla / OSM truck routing).
--
-- Numbering: 0013 is already used twice (0013_express_payout_ledger.sql and
-- 0013_rate_history.sql), so the next free prefix is 0014_.
--
-- Purely additive and idempotent: CREATE TABLE IF NOT EXISTS + CREATE INDEX IF
-- NOT EXISTS only. No DROP, no ALTER, no DELETE, no UPDATE of existing tables.
-- Safe to re-apply on preview or prod; a re-run is a no-op.
--
-- Cache lifetime is enforced in functions/api/route.js by the updated_at window
-- (30 days); the payload column holds the full route JSON that was already
-- returned to the client.

CREATE TABLE IF NOT EXISTS route_cache (
  cache_key        TEXT PRIMARY KEY,              -- normalized lane + extract date + routing-profile version, hash/string from cacheKey()
  origin           TEXT NOT NULL,
  dest             TEXT NOT NULL,
  equipment        TEXT NOT NULL,
  mode             TEXT NOT NULL,                 -- 'valhalla' only; fallbacks are never cached
  miles            REAL,
  drive_minutes    INTEGER,
  has_tolls        INTEGER NOT NULL DEFAULT 0,    -- 0/1 flag; no dollar amounts are ever stored
  toll_miles       REAL,
  polyline6        TEXT,
  payload          TEXT NOT NULL,                 -- full response JSON returned to the client
  osm_extract_date TEXT,
  created_at       TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_route_cache_lane
  ON route_cache (origin, dest, equipment);

CREATE INDEX IF NOT EXISTS idx_route_cache_updated
  ON route_cache (updated_at);
