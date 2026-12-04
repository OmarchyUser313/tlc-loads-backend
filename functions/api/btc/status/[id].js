import { json, bad } from "../../../lib/respond.js";
import { checkStatusByProvider } from "../../../lib/btc/index.js";
import { markDepositPaid } from "../../../lib/deposit.js";
import { applyBoostOnPaid } from "../../../lib/boost.js";
import { configured } from "../../../lib/usdc/base.js";
import { settleUsdcQuote } from "../../../lib/usdc/activate.js";

export async function onRequestGet({ env, params }) {
  const row = await env.DB.prepare("SELECT * FROM btc_payments WHERE id=?").bind(params.id).first();
  if (!row) return bad("invoice not found", 404);
  // earlier revision: a USDC boost poll reuses the same paid side-effects via its quote.
  if (row.provider === "usdc") {
    if (!configured(env)) return bad("USDC on Base is not configured", 503);
    if (row.status !== "paid") {
      const q = await env.DB.prepare("SELECT * FROM usdc_quotes WHERE kind='boost' AND ref_id=? ORDER BY id DESC LIMIT 1")
        .bind(String(row.id)).first();
      if (q) { try { await settleUsdcQuote(env, q); } catch (e) { /* read must not fail */ } }
    }
    const fresh = await env.DB.prepare("SELECT status,settled_at,txid FROM btc_payments WHERE id=?").bind(row.id).first() || row;
    return json({ ok: true, id: row.id, status: fresh.status, settled_at: fresh.settled_at, txid: fresh.txid, provider: "usdc", demo: false });
  }
  if (row.status === "paid" || row.status === "confirmed" || row.status === "expired") {
    return json({ ok: true, id: row.id, status: row.status, settled_at: row.settled_at, txid: row.txid, provider: row.provider, demo: row.provider === "demo" });
  }
  let result;
  try {
    result = await checkStatusByProvider(env, row.provider, { hash: row.hash, amountSats: row.amount_sats, address: row.address, id: row.id });
  } catch (e) {
    return json({ ok: true, id: row.id, status: "pending", note: "provider check failed: " + e.message });
  }
  let status = result.status || "pending";
  if (status === "pending" && row.expires_at && Date.now() > Date.parse(row.expires_at)) status = "expired";
  if (status !== row.status || result.txid) {
    await env.DB.prepare("UPDATE btc_payments SET status=?, settled_at=?, txid=?, raw=? WHERE id=?")
      .bind(status, status === "paid" || status === "confirmed" ? new Date().toISOString() : null, result.txid || null, JSON.stringify(result), row.id).run();
  }
  // earlier revision: a paid boost activates the load's boost window (existing paid
  // path reused; no new payment/release logic here).
  if (status === "paid" || status === "confirmed") {
    try { await applyBoostOnPaid(env, { invoiceId: row.id, hash: row.hash, status }); }
    catch (e) { /* status check must not fail */ }
  }
  // earlier revision: only a CONFIRMED, exact-amount deposit opens escrow by itself.
  // "paid" (in a block but under-confirmed) and "pending" (mempool) open nothing.
  if (status === "confirmed") {
    try { await markDepositPaid(env, { invoiceId: row.id, hash: row.hash || null, confirmed: true }); }
    catch (e) { /* status check must not fail */ }
  }
  return json({ ok: true, id: row.id, status, txid: result.txid || null, confirmations: result.confirmations || 0, seenInMempool: !!result.seenInMempool, provider: result.provider, demo: row.provider === "demo" });
}
