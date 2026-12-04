import { json, bad } from "../../lib/respond.js";
import { verifyWebhook } from "../../lib/btc/index.js";
import { markDepositPaid } from "../../lib/deposit.js";
import { applyBoostOnPaid } from "../../lib/boost.js";
export async function onRequestPost({ env, request }) {
  let check;
  try { check = await verifyWebhook(env, request); }
  catch (e) { return bad("webhook verify failed: " + e.message, 400); }
  if (!check.ok) return bad(check.error || "webhook rejected", 401);
  const payload = check.payload || {};
  const hash = payload.payment_hash || payload.hash || null;
  if (hash) {
    await env.DB.prepare("UPDATE btc_payments SET status='paid', settled_at=datetime('now') WHERE hash=? AND status='pending'").bind(hash).run();
  }
  const invoiceId = payload.invoiceId || payload.id || (payload.invoice && payload.invoice.id) || null;
  // earlier revision: remember pending boost rows BEFORE the updates below so a
  // redelivered webhook cannot extend a boost window twice.
  let boostWasPending = false;
  for (const ref of [hash, invoiceId].filter(Boolean).map(String)) {
    const br = await env.DB.prepare("SELECT status FROM btc_payments WHERE (id=? OR hash=?) AND kind='boost' LIMIT 1").bind(ref, ref).first();
    if (br && br.status === "pending") { boostWasPending = true; break; }
  }
  let sawPayment = false;
  if (hash) sawPayment = true;
  if (invoiceId && String(payload.type || "") !== "InvoiceCreated") {
    const event = String(payload.type || "");
    const status = event === "InvoiceSettled" ? "paid" : (event === "InvoiceInvalid" ? "expired" : "pending");
    await env.DB.prepare("UPDATE btc_payments SET status=?, settled_at=? WHERE id=? AND status='pending'")
      .bind(status, status === "paid" ? new Date().toISOString() : null, String(invoiceId)).run();
    if (status === "paid") sawPayment = true;
  }
  // earlier revision: a webhook alone cannot establish on-chain confirmations, so it
  // never opens escrow. The status poll (confirmed:true) opens a paid deposit.
  // No money is moved here.
  if (sawPayment) {
    try { await markDepositPaid(env, { invoiceId: invoiceId || null, hash: hash || null, confirmed: false }); }
    catch (e) { /* detection must not fail webhook */ }
  }
  // earlier revision: activate a boost on the existing paid-detection path.
  if (boostWasPending && sawPayment) {
    try { await applyBoostOnPaid(env, { invoiceId: invoiceId || null, hash: hash || null, status: "paid" }); }
    catch (e) { /* detection must not fail webhook */ }
  }
  return json({ ok: true, verified: !!check.verified, poll: !!check.poll, provider: check.provider, updated: !!(hash || invoiceId) });
}
