// TLC Ops earlier revision + 38 — POST /api/admin/usdc/report (PREVIEW).
// External host watcher reports a USDC Transfer sighting. Auth is the NEW
// USDC_WATCHER_SECRET (x-watcher-secret), never the admin secret. The route
// re-checks everything it can from its own D1: quote exists and pending, not
// expired, amount equals the quote's exact integer units, and the tx hash +
// log index are not already claimed/reported. A sighting alone marks the quote
// "seen by watcher" — it is NOT paid until the keyed primary confirms AND a
// second source agrees (earlier revision).
// earlier revision: watcher secret is compared in constant time (hash + timing-safe).
import { json, bad, readJson } from "../../../lib/respond.js";
import { configured, QUOTE_TTL_MS } from "../../../lib/usdc/base.js";
import { safeEqual } from "../../../lib/timing.js";

export async function onRequestPost({ env, request }) {
  if (!configured(env)) return bad("USDC on Base is not configured", 503);
  const secret = env && env.USDC_WATCHER_SECRET;
  if (!secret) return bad("watcher not configured", 503);
  if (!(await safeEqual(request.headers.get("x-watcher-secret"), secret)))
    return bad("watcher secret required", 401);

  const b = await readJson(request);
  if (!b) return bad("bad body", 400);
  const qid = b.quoteId != null ? b.quoteId : b.id;
  const txHash = b.txHash;
  const logIndex = b.logIndex;
  const block = b.block;
  const amountUnits = b.amountUnits;
  if (qid == null || typeof txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(txHash) ||
      !/^\d+$/.test(String(amountUnits)) ||
      !Number.isSafeInteger(Number(logIndex)) || Number(logIndex) < 0 ||
      !Number.isSafeInteger(Number(block)) || Number(block) < 0) {
    return bad("bad report fields", 400);
  }

  const row = await env.DB.prepare("SELECT * FROM usdc_quotes WHERE id=?").bind(String(qid)).first();
  if (!row) return bad("quote not found", 404);
  if (row.status !== "pending") return bad("quote not pending", 409);
  const created = row.created_at ? Date.parse(row.created_at) : NaN;
  if (Number.isFinite(created) && (Date.now() - created) > QUOTE_TTL_MS)
    return bad("quote expired", 409);
  if (String(row.amount_units) !== String(amountUnits)) return bad("amount mismatch", 400);
  if (Number(block) <= Number(row.start_block)) return bad("block not after quote start", 400);

  const claimed = await env.DB.prepare(
    "SELECT id FROM usdc_quotes WHERE lower(tx_hash)=lower(?) AND log_index=? AND status='paid'"
  ).bind(txHash, Number(logIndex)).first();
  if (claimed) return bad("transfer already claimed by another quote", 409);

  const seen = await env.DB.prepare(
    "SELECT id,quote_id FROM usdc_watcher_sightings WHERE lower(tx_hash)=lower(?) AND log_index=?"
  ).bind(txHash, Number(logIndex)).all();
  const srows = seen.results || [];
  if (srows.some((s) => String(s.quote_id) !== String(row.id)))
    return bad("transfer already reported for another quote", 409);

  if (!srows.length) {
    try {
      await env.DB.prepare(
        "INSERT INTO usdc_watcher_sightings (quote_id,tx_hash,log_index,block_number,amount_units) VALUES (?,?,?,?,?)"
      ).bind(String(row.id), txHash, Number(logIndex), Number(block), String(amountUnits)).run();
    } catch (e) {
      // Concurrent duplicate insert: idempotent, never an error to the watcher.
      return json({ ok: true, recorded: false, status: "seen by watcher" });
    }
  }
  return json({ ok: true, recorded: srows.length === 0, status: "seen by watcher", id: row.id });
}
