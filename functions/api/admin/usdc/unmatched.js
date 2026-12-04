// TLC Ops earlier revision — POST /api/admin/usdc/unmatched (PREVIEW).
// The external watcher reports every USDC Transfer to the receive address that
// matches no open quote (tx hash, log index, block, amount). Auth is the same
// USDC_WATCHER_SECRET as /report, compared in constant time. Stored in D1 so a
// human can see late/over/under/duplicate payments without a public-RPC scan.
// No quote is marked paid here; this route only records a transfer for humans.
import { json, bad, readJson } from "../../../lib/respond.js";
import { configured } from "../../../lib/usdc/base.js";
import { safeEqual } from "../../../lib/timing.js";

export async function onRequestPost({ env, request }) {
  if (!configured(env)) return bad("USDC on Base is not configured", 503);
  const secret = env && env.USDC_WATCHER_SECRET;
  if (!secret) return bad("watcher not configured", 503);
  if (!(await safeEqual(request.headers.get("x-watcher-secret"), secret)))
    return bad("watcher secret required", 401);

  const b = await readJson(request);
  if (!b) return bad("bad body", 400);
  const { txHash, logIndex, block, amountUnits } = b;
  if (typeof txHash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(txHash) ||
      !/^\d+$/.test(String(amountUnits)) ||
      !Number.isSafeInteger(Number(logIndex)) || Number(logIndex) < 0 ||
      !Number.isSafeInteger(Number(block)) || Number(block) < 0) {
    return bad("bad unmatched fields", 400);
  }

  let recorded = false;
  try {
    const r = await env.DB.prepare(
      "INSERT OR IGNORE INTO usdc_unmatched_transfers (tx_hash,log_index,block_number,amount_units) VALUES (?,?,?,?)"
    ).bind(txHash, Number(logIndex), Number(block), String(amountUnits)).run();
    recorded = !!(r && r.meta && typeof r.meta.changes === "number" ? r.meta.changes : 1);
  } catch (e) {
    return bad("unmatched store unavailable", 503);
  }
  return json({ ok: true, recorded });
}
