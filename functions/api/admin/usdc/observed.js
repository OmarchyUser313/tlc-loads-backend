// TLC Loads earlier revision (observed-route re-issue) — POST /api/admin/usdc/observed
// PREVIEW ONLY. A external watcher submits a SIGNED observation of a native-USDC
// Transfer; the site alone decides "paid". HMAC-SHA256 over the RAW body bytes
// with USDC_WATCHER_SECRET — never ADMIN_SECRET. No key, no signing of payments,
// no settlement, no transfer: only D1 quote activation through the SAME shared
// activation path a successful checkPaid uses.
import { json, bad } from "../../../lib/respond.js";
import { configured, QUOTE_TTL_MS } from "../../../lib/usdc/base.js";
import { safeEqual } from "../../../lib/timing.js";
import { activatePaidQuote } from "../../../lib/usdc/activate.js";

const TX_RE = /^0x[0-9a-fA-F]{64}$/;
const SIG_RE = /^[0-9a-f]{64}$/;       // lowercase hex only, as specified
const UNITS_RE = /^[0-9]+$/;           // exact decimal micro-USDC integer string

function toHex(bytes) {
  const b = new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}

async function hmacHex(rawBytes, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(await crypto.subtle.sign("HMAC", key, rawBytes));
}

function quoteState(row) {
  return {
    status: row.status || "paid",
    paidAt: row.paid_at || null,
    txHash: row.tx_hash || null,
    logIndex: row.log_index == null ? null : Number(row.log_index),
  };
}

// A replay returns the EXISTING state; it never writes and never activates again.
async function existing(env, row, obs, note) {
  if (!row && obs) {
    const rs = await env.DB.prepare(
      "SELECT id,kind,ref_id,usd,amount_units,start_block,status,tx_hash,log_index,created_at,paid_at FROM usdc_quotes WHERE id=?"
    ).bind(String(obs.quote_id)).first();
    row = rs || null;
  }
  return json({
    ok: true, replay: true, activated: false, effects: [],
    id: row ? row.id : (obs ? obs.quote_id : null),
    quoteId: row ? row.id : (obs ? obs.quote_id : null),
    ...quoteState(row || {}), note,
  });
}

export async function onRequestPost({ env, request }) {
  if (!configured(env)) return bad("USDC on Base is not configured", 503);

  // Env unset => 503; header absent/wrong => 401. No state change before this
  // passes. ADMIN_SECRET is deliberately never read here.
  const secret = env && env.USDC_WATCHER_SECRET;
  if (typeof secret !== "string" || !secret) return bad("watcher not configured", 503);

  let raw;
  try { raw = await request.arrayBuffer(); } catch { return bad("bad body", 400); }
  const supplied = request.headers.get("x-tlc-watcher");
  if (!supplied || !SIG_RE.test(supplied)) return bad("watcher signature required", 401);
  let expected;
  try { expected = await hmacHex(raw, secret); }
  catch { return bad("signature unavailable", 503); }
  // Constant-time comparison (hash-then-XOR), never a JS === on the secret.
  if (!(await safeEqual(supplied, expected))) return bad("bad watcher signature", 401);

  let b;
  try { b = JSON.parse(new TextDecoder().decode(raw)); }
  catch { return bad("bad body", 400); }
  if (!b || typeof b !== "object" || Array.isArray(b)) return bad("bad body", 400);

  const unitsText = b.quoteAmountUnits;
  const txRaw = b.txHash;
  const logIndex = b.logIndex;
  const blockNumber = b.blockNumber;
  if (typeof unitsText !== "string" || !UNITS_RE.test(unitsText))
    return bad("quoteAmountUnits must be a decimal integer string", 400);
  let amount;
  try { amount = BigInt(unitsText); } catch { return bad("bad amount", 400); }
  if (amount <= 0n || amount > BigInt(Number.MAX_SAFE_INTEGER))
    return bad("amount out of range", 400);
  if (typeof txRaw !== "string" || !TX_RE.test(txRaw)) return bad("bad txHash", 400);
  if (!Number.isSafeInteger(logIndex) || logIndex < 0) return bad("logIndex must be an integer", 400);
  if (!Number.isSafeInteger(blockNumber) || blockNumber < 0) return bad("blockNumber must be an integer", 400);
  const tx = txRaw.toLowerCase(); // normalise for exact-replay lookup

  // Replay by transfer identity, before any amount lookup or write.
  const obs = await env.DB.prepare(
    "SELECT id,quote_id,amount_units,tx_hash,log_index,block_number,created_at FROM usdc_observations WHERE tx_hash=? AND log_index=?"
  ).bind(tx, logIndex).first();
  if (obs) return await existing(env, null, obs, "observation already recorded");
  const claimed = await env.DB.prepare(
    "SELECT id,kind,ref_id,usd,amount_units,start_block,status,tx_hash,log_index,created_at,paid_at FROM usdc_quotes WHERE lower(tx_hash)=? AND log_index=?"
  ).bind(tx, logIndex).first();
  if (claimed) return await existing(env, claimed, null, "transfer already recorded");

  // The amount — not the tx hash — selects the quote, exactly and uniquely.
  const rs = await env.DB.prepare(
    "SELECT id,kind,ref_id,usd,amount_units,start_block,status,tx_hash,log_index,created_at,paid_at FROM usdc_quotes WHERE status='pending' AND amount_units=?"
  ).bind(Number(amount)).all();
  const now = Date.now();
  const pending = (rs.results || []).filter((q) => {
    const created = q.created_at ? Date.parse(q.created_at) : NaN;
    return !(Number.isFinite(created) && (now - created) > QUOTE_TTL_MS);
  });
  if (pending.length > 1)
    return bad("amount matches more than one pending quote; refusing", 409,
      { matches: pending.length });
  if (pending.length === 0) {
    // Return existing state only when this very transfer was already paid;
    // never pay an expired or absent quote on a late/duplicate observation.
    const prior = await env.DB.prepare(
      "SELECT id,kind,ref_id,usd,amount_units,start_block,status,tx_hash,log_index,created_at,paid_at FROM usdc_quotes WHERE amount_units=? ORDER BY id DESC LIMIT 20"
    ).bind(Number(amount)).all();
    const same = (prior.results || []).find((q) =>
      q.status === "paid" && String(q.tx_hash || "").toLowerCase() === tx && Number(q.log_index) === logIndex);
    if (same) return await existing(env, same, null, "quote already paid by this transfer");
    return bad("no unique pending quote for that exact amount (expired, paid or unknown)", 409);
  }

  const row = pending[0];
  if (blockNumber <= Number(row.start_block))
    return bad("block is not after the quote start block", 409);

  // Shared paid path: atomic claim + observation insert, then the exact same
  // ad alert / boost activation a successful checkPaid performs.
  const result = await activatePaidQuote(env, row, {
    status: "paid", txHash: tx, logIndex, blockNumber,
    confirmations: 0, sources: ["watcher-hmac"],
    note: "signed watcher observation",
  }, {
    observation: {
      quoteId: row.id, amountUnits: String(amount), txHash: tx,
      logIndex, blockNumber,
    },
  });
  if (result.replay) {
    const fresh = await env.DB.prepare(
      "SELECT id,kind,ref_id,usd,amount_units,start_block,status,tx_hash,log_index,created_at,paid_at FROM usdc_quotes WHERE id=?"
    ).bind(String(row.id)).first();
    return await existing(env, fresh || row, null, "observation already recorded");
  }
  if (!result.activated) return bad(result.note || "activation failed", 409);
  return json({
    ok: true, replay: false, activated: true, effects: result.effects || [],
    id: row.id, quoteId: row.id, status: result.status,
    txHash: tx, logIndex, blockNumber, amountUnits: String(amount),
    note: result.note || null,
  });
}
