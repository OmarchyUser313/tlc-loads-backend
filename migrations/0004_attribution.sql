-- earlier revision — PREVIEW ONLY. Additive attribution + rate-note columns on posts.
-- ADD COLUMN only: non-destructive, no rebuild.
-- rate stays INTEGER NOT NULL and the public rate >= 100 rule is unchanged.
ALTER TABLE posts ADD COLUMN origin_poster TEXT;
ALTER TABLE posts ADD COLUMN board_poster  TEXT;
ALTER TABLE posts ADD COLUMN rate_note    TEXT;
