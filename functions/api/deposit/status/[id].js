// earlier revision Part C: read-only deposit status for the poster's UI.
import { json, bad } from "../../../lib/respond.js";

export async function onRequestGet({ env, params }) {
  const id = String(params.id || "");
  const d = await env.DB.prepare("SELECT * FROM deposits WHERE id=?").bind(id).first();
  if (!d) return bad("deposit not found", 404);
  return json({
    ok: true, id, loadId: d.load_id, state: d.state,
    amountSats: d.amount_sats,
    price: { usdPerBtc: d.price_usd_per_btc, asOf: d.price_as_of, source: d.price_source },
    createdAt: d.created_at, paidAt: d.paid_at,
    paidFrom: d.paid_from || null,
    refundAmountSats: d.refund_amount_sats || null,
    refundFrom: d.refund_from || null,
    approver: d.approver || null, decisionAt: d.decision_at || null,
    note: d.note || null,
  });
}
