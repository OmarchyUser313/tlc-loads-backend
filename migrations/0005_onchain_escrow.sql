-- TLC Ops earlier revision — PHASE 1 on-chain carrier payout from the dedicated
-- operator-held escrow wallet. ADDITIVE ONLY.
-- NO key material is stored in D1 (the spend credential lives only in the
-- Pages env as ESCROW_ONCHAIN_KEY). This migration adds only metadata columns:
--   escrow.rail / carrier_address / return_address / change_address / onchain_txid
--   approval_tokens.rail   (which approval route a token was issued for)
--   config.onchain_release_enabled  (default FALSE — named human enables)
-- The Lightning hold path (lnd.js / release.js / settle / cancel) is untouched.
ALTER TABLE escrow ADD COLUMN rail TEXT NOT NULL DEFAULT 'lightning';
ALTER TABLE escrow ADD COLUMN carrier_address TEXT;
ALTER TABLE escrow ADD COLUMN return_address TEXT;
ALTER TABLE escrow ADD COLUMN change_address TEXT;
ALTER TABLE escrow ADD COLUMN onchain_txid TEXT;
ALTER TABLE approval_tokens ADD COLUMN rail TEXT NOT NULL DEFAULT 'lightning';
INSERT OR IGNORE INTO auto_release_config (key, value) VALUES ('onchain_release_enabled', 'false');
