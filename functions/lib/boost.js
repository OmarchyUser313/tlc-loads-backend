// earlier revision — load boost activation (PREVIEW). No payment code: this module is
// called ONLY by the existing paid-detection paths (status poll + webhook).
// Default boost length is 24 hours (the operator-approved value); env BOOST_HOURS
// may override. No invoice is settled, cancelled or released here.

export const DEFAULT_BOOST_HOURS = 24;

export function boostHours(env) {
  const n = Number(env && env.BOOST_HOURS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_BOOST_HOURS;
}

// Extend a load's boost window from the later of "now" and the current
// unexpired window. Idempotent per transition (callers guard on paid transition).
export async function applyBoostOnPaid(env, { invoiceId = null, hash = null, status = null } = {}) {
  if (status !== "paid" && status !== "confirmed") return { updated: false, reason: "not paid" };
  if (!invoiceId && !hash) return { updated: false };
  let pay = null;
  if (invoiceId) pay = await env.DB.prepare("SELECT * FROM btc_payments WHERE id=? AND kind='boost'").bind(String(invoiceId)).first();
  if (!pay && hash) pay = await env.DB.prepare("SELECT * FROM btc_payments WHERE hash=? AND kind='boost'").bind(String(hash)).first();
  if (!pay || !pay.load_id) return { updated: false, reason: "no boost ledger row" };

  const hours = boostHours(env);
  const post = await env.DB.prepare("SELECT boosted_until FROM posts WHERE id=?").bind(pay.load_id).first();
  let base = Date.now();
  if (post && post.boosted_until) {
    const t = Date.parse(post.boosted_until);
    if (Number.isFinite(t) && t > base) base = t; // extend an unexpired boost
  }
  const until = new Date(base + hours * 3600 * 1000).toISOString();
  await env.DB.prepare("UPDATE posts SET boosted_until=? WHERE id=?").bind(until, pay.load_id).run();
  return { updated: true, loadId: pay.load_id, boostedUntil: until, hours };
}
