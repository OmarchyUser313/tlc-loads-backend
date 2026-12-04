// TLC Ops earlier revision — GET /api/usdc/status/<quoteId> (PREVIEW, read-only).
// Polls a USDC quote; on an exact, confirmed transfer it activates the SAME
// paid side-effects as BTCPay (alert / boosted_until). No money moves.
import { json, bad } from "../../../lib/respond.js";
import { configured, formatUnits } from "../../../lib/usdc/base.js";
import { settleUsdcQuote } from "../../../lib/usdc/activate.js";

export async function onRequestGet({ env, params }) {
  if (!configured(env)) return bad("USDC on Base is not configured", 503);
  const row = await env.DB.prepare("SELECT * FROM usdc_quotes WHERE id=?").bind(params.id).first();
  if (!row) return bad("quote not found", 404);
  const r = await settleUsdcQuote(env, row);
  return json({
    ok: true, id: row.id, kind: row.kind, status: r.status || row.status,
    amountUsdc: formatUnits(row.amount_units), // display only; match uses the integer
    amountUnits: String(row.amount_units),
    paid: r.status === "paid", paidNow: !!r.activated,
    confirmations: r.confirmations || 0, note: r.note || null,
    txHash: r.txHash || row.tx_hash || null,
  });
}
