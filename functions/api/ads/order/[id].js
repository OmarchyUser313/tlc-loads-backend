// earlier revision — GET /api/ads/order/<id> (PREVIEW). Status from BTCPay; no writes
// except the local order row and the reused alert outbox. Never moves money.
import { json, bad } from "../../../lib/respond.js";
import { checkStatusByProvider } from "../../../lib/btc/index.js";
import { alertAdPaid } from "../../../lib/ads.js";
import { configured } from "../../../lib/usdc/base.js";
import { settleUsdcQuote } from "../../../lib/usdc/activate.js";

export async function onRequestGet({ env, params }) {
  let row = await env.DB.prepare("SELECT * FROM ad_orders WHERE id=?").bind(params.id).first();
  if (!row) return bad("order not found", 404);
  // earlier revision: a USDC ad order reuses the same paid side-effects via its quote.
  if (String(row.invoice_id || "").startsWith("usdc:")) {
    if (!configured(env)) return bad("USDC on Base is not configured", 503);
    const q = await env.DB.prepare("SELECT * FROM usdc_quotes WHERE kind='ad' AND ref_id=? ORDER BY id DESC LIMIT 1")
      .bind(String(row.id)).first();
    if (q) {
      try { await settleUsdcQuote(env, q); } catch (e) { /* read must not fail */ }
      const fresh = await env.DB.prepare("SELECT * FROM ad_orders WHERE id=?").bind(row.id).first();
      if (fresh) row = fresh;
    }
    return json({
      ok: true, id: row.id, status: row.status, placement: row.placement,
      amountUsd: row.amount_usd, paidAt: row.paid_at, pay: "usdc",
    });
  }
  let status = row.status;
  if (status === "pending") {
    let result;
    try {
      result = await checkStatusByProvider(env, "btcpay", { id: row.invoice_id });
    } catch (e) {
      return json({ ok: true, id: row.id, status: "pending", note: "provider check failed: " + e.message });
    }
    status = result.status || "pending";
    if (status !== row.status) {
      const paidAt = (status === "paid") ? new Date().toISOString() : null;
      let upd = null;
      try {
        upd = await env.DB.prepare("UPDATE ad_orders SET status=?, paid_at=? WHERE id=? AND status='pending'")
          .bind(status, paidAt, row.id).run();
      } catch (e) { /* read path must not fail on a ledger write */ }
      const changed = !upd || !upd.meta || typeof upd.meta.changes !== "number" || upd.meta.changes > 0;
      if (status === "paid" && changed) {
        try { await alertAdPaid(env, row); } catch (e) { /* alert must not fail the read */ }
      }
      // Re-read so the response reflects the transition just written.
      const fresh = await env.DB.prepare("SELECT * FROM ad_orders WHERE id=?").bind(row.id).first();
      if (fresh) row = fresh;
    }
  }
  return json({
    ok: true, id: row.id, status, placement: row.placement,
    amountUsd: row.amount_usd, paidAt: row.paid_at,
  });
}
