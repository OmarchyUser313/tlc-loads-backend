// TLC Ops earlier revision + 38 — GET /api/admin/usdc (PREVIEW). Admin read only.
// Open quotes, paid quotes, and unmatched incoming USDC transfers.
// earlier revision: unmatched transfers are read from the D1 table the external watcher
// fills via POST /api/admin/usdc/unmatched — NO public-RPC scan (those 429
// from Cloudflare and hid late/over/under/duplicate money from the human).
// No secret leaves the server; never prints/holds the watch address in config.
import { json, bad } from "../../lib/respond.js";
import { adminAuthorized } from "../../lib/db.js";
import { configured, safeMsg, QUOTE_TTL_MS } from "../../lib/usdc/base.js";

export async function onRequestGet({ env, request }) {
  if (!configured(env)) return bad("USDC on Base is not configured", 503);
  if (!(await adminAuthorized(env, request, null))) return bad("admin secret required", 401);

  const all = await env.DB.prepare(
    "SELECT id,kind,ref_id,usd,amount_units,start_block,status,tx_hash,log_index,created_at,paid_at FROM usdc_quotes ORDER BY id DESC LIMIT 500"
  ).all();
  const rows = all.results || [];
  const now = Date.now();
  const open = [], expired = [], paid = [];
  for (const r of rows) {
    const age = Number.isFinite(Date.parse(r.created_at)) ? now - Date.parse(r.created_at) : 0;
    if (r.status === "paid") paid.push(r);
    else if (r.status === "pending" && age > QUOTE_TTL_MS) expired.push(r);
    else if (r.status === "pending") open.push(r);
  }

  // earlier revision (observed): signed watcher observations, newest first. A DB that
  // predates the additive migration simply reports an empty list.
  let observations = [], observationsNote = null;
  try {
    const obs = await env.DB.prepare(
      "SELECT id,quote_id,amount_units,tx_hash,log_index,block_number,created_at FROM usdc_observations ORDER BY id DESC LIMIT 500"
    ).all();
    observations = (obs.results || []).map((o) => ({
      id: o.id, quoteId: o.quote_id, amountUnits: String(o.amount_units),
      txHash: o.tx_hash, logIndex: Number(o.log_index), blockNumber: Number(o.block_number),
      createdAt: o.created_at,
    }));
  } catch (e) {
    observationsNote = "observations unavailable: " + safeMsg(e.message);
  }

  let unmatched = [], unmatchedNote = null;
  try {
    const rs = await env.DB.prepare(
      "SELECT tx_hash,log_index,block_number,amount_units FROM usdc_unmatched_transfers ORDER BY block_number DESC, log_index DESC LIMIT 500"
    ).all();
    unmatched = (rs.results || []).map((t) => ({
      block: Number(t.block_number), txHash: t.tx_hash, logIndex: Number(t.log_index),
      amountUnits: String(t.amount_units),
    }));
  } catch (e) {
    unmatchedNote = "transfer scan unavailable: " + safeMsg(e.message);
  }

  return json({
    ok: true,
    quoteCounts: { open: open.length, expired: expired.length, paid: paid.length },
    openQuotes: open, expiredQuotes: expired, paidQuotes: paid,
    observationCount: observations.length, observations, observationsNote,
    unmatchedTransfers24h: unmatched,
    unmatchedNote,
  });
}
