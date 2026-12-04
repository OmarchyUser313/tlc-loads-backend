// earlier revision: admin READ route — every deposit currently owed a refund.
// ADMIN_SECRET required (x-admin-secret header). Read-only; no payment, no
// write. "so nothing owed is forgotten" — the operator refunds by hand.
import { json, bad } from "../../../lib/respond.js";
import { adminAuthorized } from "../../../lib/db.js";

export async function onRequestGet({ env, request }) {
  if (!(await adminAuthorized(env, request, null))) return bad("admin secret required", 401);
  let rs;
  try {
    rs = await env.DB.prepare(
      "SELECT id,load_id,amount_sats,refund_amount_sats,refund_from,paid_from,state,approver,decision_at,note,created_at,paid_at FROM deposits WHERE state='refund_due' ORDER BY COALESCE(decision_at,created_at) DESC, id DESC LIMIT 500"
    ).all();
  } catch (e) { return bad("could not list refunds due: " + e.message, 500); }
  const deposits = (rs.results || []).map(function (d) {
    return {
      id: d.id, loadId: d.load_id,
      amountSats: d.amount_sats,
      refundAmountSats: d.refund_amount_sats || d.amount_sats,
      refundFrom: d.refund_from || d.paid_from || null,
      state: d.state, approver: d.approver || null,
      decisionAt: d.decision_at || null, paidAt: d.paid_at || null,
      note: d.note || null,
    };
  });
  const totalSats = deposits.reduce((s, d) => s + Number(d.refundAmountSats || 0), 0);
  return json({ ok: true, count: deposits.length, totalRefundSats: totalSats, deposits, note: "No payment was sent — refund by hand" });
}
