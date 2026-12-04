// earlier revision — refundable escrow deposit rules and state transitions.
// Preview only. This module never creates, signs, sends, refunds or settles a
// payment. The operator refunds by hand.

import { usdToSats } from "./btc/price.js";

// Rule: 10% of the load or 20k sats, whichever is greater per load.
export const MIN_DEPOSIT_SATS = 20000;
export const DEPOSIT_RATE = 0.10;

// What counts as PAID (uses the pay panel's existing detection, onchain.js
// checkStatus + requiredConfirmations):
//   amount        — an output paying the EXACT deposit amount (greater of
//                   20,000 sats or 10% of the load rate at deposit creation)
//                   to the configured on-chain address; an underpayment does
//                   not match and opens nothing.
//   confirmations — the threshold the pay panel already uses:
//                   BTC_ONCHAIN_CONFIRMATIONS when set >=1, else 1 in
//                   ONCHAIN_TEST_MODE, else 3. The status poll reports
//                   status === "confirmed" only at/above this threshold; a
//                   mempool ("pending") or under-confirmed ("paid") payment
//                   opens nothing.
// A confirmed, exact-amount deposit opens escrow on its own: no named-human
// review step between "deposit paid" and "escrow approved".

// Same live price source + conversion helper as the pay panel.
export function depositAmount(rateUsd, price) {
  const usd = Number(rateUsd);
  const usdPerBtc = Number(price && price.usdPerBtc);
  if (!Number.isFinite(usd) || usd < 0) throw new Error("invalid load rate");
  if (!Number.isFinite(usdPerBtc) || usdPerBtc <= 0) throw new Error("price unavailable");
  const tenPercentSats = usdToSats(usd * DEPOSIT_RATE, usdPerBtc);
  return {
    amountSats: Math.max(MIN_DEPOSIT_SATS, tenPercentSats),
    tenPercentSats,
    minSats: MIN_DEPOSIT_SATS,
    priceUsdPerBtc: usdPerBtc,
    priceAsOf: price.asOf || new Date().toISOString(),
    priceSource: price.source || null,
  };
}

function paidFromLabel(row) {
  if (!row) return null;
  let rail = null;
  try { rail = JSON.parse(row.raw || "{}").rail || null; } catch (e) { /* ignore */ }
  const parts = [row.provider, rail].filter(Boolean);
  if (row.hash) parts.push("hash " + row.hash);
  else if (row.address) parts.push("address " + row.address);
  return parts.length ? parts.join(" · ") : null;
}

const AUTO_APPROVER = "deposit payment (auto-open)";

// Called by the real payment-detection paths (webhook + status poll).
// Only a CONFIRMED, exact-amount deposit (confirmed:true from the status poll)
// opens escrow by itself. Underpaid / unconfirmed / under-confirmed payments
// are ignored here: they open nothing and change no state.
// No payment, refund, settle or cancel is ever issued.
export async function markDepositPaid(env, { invoiceId = null, hash = null, confirmed = false } = {}) {
  if (confirmed !== true) return { updated: false, reason: "not confirmed — nothing opened" };
  if (!invoiceId && !hash) return { updated: false };
  let d = null;
  if (invoiceId) {
    d = await env.DB.prepare("SELECT * FROM deposits WHERE invoice_id=? LIMIT 1").bind(String(invoiceId)).first();
  }
  if (!d && hash) {
    d = await env.DB.prepare("SELECT * FROM deposits WHERE payment_hash=? LIMIT 1").bind(String(hash)).first();
  }
  if (!d || !["unpaid", "awaiting_review"].includes(d.state))
    return { updated: false, state: d ? d.state : null, id: d ? d.id : null };
  const pay = await env.DB.prepare(
    "SELECT provider,hash,address,raw FROM btc_payments WHERE id=? OR hash=? LIMIT 1"
  ).bind(d.invoice_id || "", hash || "").first();
  const paidFrom = paidFromLabel(pay);
  await env.DB.prepare(
    "UPDATE deposits SET state='approved', paid_at=datetime('now'), paid_from=?, approver=?, decision_at=datetime('now'), note=? WHERE id=? AND state IN ('unpaid','awaiting_review')"
  ).bind(paidFrom, AUTO_APPROVER, "paid deposit confirmed on-chain — escrow opened automatically", d.id).run();
  await env.DB.prepare(
    "UPDATE posts SET escrow_approved=1, escrow_approved_by=?, escrow_approved_at=datetime('now'), deposit_state='approved' WHERE id=? AND status='open'"
  ).bind(AUTO_APPROVER, d.load_id).run();
  return { updated: true, autoOpened: true, id: d.id, loadId: d.load_id, paidFrom };
}

const OPEN_DEPOSIT_STATES = ["unpaid", "awaiting_review", "approved", "escrow_opened"];

async function findOpenDeposit(env, loadId) {
  return env.DB.prepare(
    "SELECT * FROM deposits WHERE load_id=? AND state IN ('unpaid','awaiting_review','approved','escrow_opened') ORDER BY created_at DESC, id DESC LIMIT 1"
  ).bind(loadId).first();
}

// earlier revision decision "returned": this is EXACTLY the marking, nothing else.
// When the escrow on a post ends (released or cancelled), or the post is
// blocked by a named human, mark the deposit "refund due" with the amount and
// the paying address if known. No payment instruction is issued — the operator
// refunds by hand. Optional note/approver are audit metadata for a block.
export async function postCompletionDepositDisposition(env, { loadId, note = null, approver = null } = {}) {
  const d = await findOpenDeposit(env, loadId);
  if (!d) return { marked: false, loadId: loadId || null };
  const refundNote = note || "escrow ended — deposit returned by named human";
  await env.DB.prepare(
    "UPDATE deposits SET state='refund_due', refund_amount_sats=?, refund_from=?, note=?, approver=?, decision_at=datetime('now') WHERE id=? AND state IN ('unpaid','awaiting_review','approved','escrow_opened')"
  ).bind(d.amount_sats, d.paid_from || null, refundNote, approver || null, d.id).run();
  await env.DB.prepare("UPDATE posts SET deposit_state='refund_due' WHERE id=?").bind(d.load_id).run();
  return {
    marked: true, id: d.id, loadId: d.load_id,
    amountSats: d.amount_sats, refundFrom: d.paid_from || null,
    note: "No payment was sent — refund by hand",
  };
}

export { OPEN_DEPOSIT_STATES };
