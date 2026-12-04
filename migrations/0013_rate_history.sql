-- Earlier revision — additive rate history. No DROP, DELETE, ALTER or UPDATE.
CREATE TABLE IF NOT EXISTS rate_observations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  obs_date TEXT NOT NULL,
  origin_city TEXT NOT NULL,
  origin_state TEXT NOT NULL,
  dest_city TEXT NOT NULL,
  dest_state TEXT NOT NULL,
  lane_key TEXT NOT NULL,
  state_lane_key TEXT NOT NULL,
  equipment TEXT NOT NULL CHECK (equipment IN ('Box Truck', 'Power Only')),
  rate_usd INTEGER NOT NULL CHECK (rate_usd > 0),
  miles INTEGER,
  rpm REAL,
  source_file TEXT NOT NULL,
  dedupe_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_rate_obs_lane ON rate_observations(lane_key, equipment, obs_date);
CREATE INDEX IF NOT EXISTS idx_rate_obs_state_lane ON rate_observations(state_lane_key, equipment, obs_date);
CREATE INDEX IF NOT EXISTS idx_rate_obs_date ON rate_observations(obs_date);
