-- earlier revision Part C: escrow approval mark on posts. Additive, default DENY.
-- Apply to the preview database only. Production needs the same migration
-- applied under separate approval (the D1 database is shared by both branches).
ALTER TABLE posts ADD COLUMN escrow_approved    INTEGER NOT NULL DEFAULT 0;
ALTER TABLE posts ADD COLUMN escrow_approved_by TEXT;
ALTER TABLE posts ADD COLUMN escrow_approved_at TEXT;
CREATE INDEX IF NOT EXISTS idx_posts_escrow_approved ON posts(status, escrow_approved);
