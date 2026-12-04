import { json, bad } from "../../../lib/respond.js";
import { lookup } from "../../../escrow/lnd.js";

export async function onRequestGet({ env, params }) {
  const row = await env.DB.prepare("SELECT id,load_id,payment_hash,amount_sats,state,cltv_expiry,funded_at,released_at,approver,release_note FROM escrow WHERE id=?").bind(params.id).first();
  if (!row) return bad("escrow record not found", 404);
  let result;
  // lookup() reads ref.paymentHash (camelCase); D1 rows use payment_hash.
  // Map it explicitly or LND receives payment_hash=undefined -> HTTP 400 and
  // the node's ACCEPTED/SETTLED state can never be detected.
  try { result = await lookup(env, { ...row, id: row.id, paymentHash: row.payment_hash }); }
  catch (e) { result = { status: row.state, error: e.message }; }
  // SECURITY: polling must never overwrite a protected/terminal D1 state.
  // A disputed escrow stays frozen even if the node reports ACCEPTED; a
  // released/cancelled escrow is final. Only forward transitions from a
  // non-protected state are adopted; node SETTLED maps to "released".
  const PROTECTED = new Set(["disputed", "released", "cancelled"]);
  const ORDER = { created: 0, funded: 1, held: 1, released: 2, cancelled: 2, expired: 2 };
  let next = row.state;
  if (!PROTECTED.has(row.state)) {
    const mapped = result.status === "settled" ? "released" : (result.status || row.state);
    if (mapped !== row.state && (ORDER[mapped] ?? 0) >= (ORDER[row.state] ?? 0)) next = mapped;
  }
  if (next !== row.state) {
    const stamp = next === "funded" ? "funded_at=datetime('now')" : (next === "released" || next === "cancelled") ? "released_at=datetime('now')" : "";
    await env.DB.prepare("UPDATE escrow SET state=?" + (stamp ? "," + stamp : "") + " WHERE id=?").bind(next, row.id).run();
    await env.DB.prepare("UPDATE btc_payments SET status=? WHERE id=?").bind(next, row.id).run();
  }
  return json({ ok: true, id: row.id, state: next, lndState: result.lndState || null, amountSats: row.amount_sats, fundedAt: row.funded_at, releasedAt: row.released_at, approver: row.approver, note: row.release_note, mock: !!result.mock, error: result.error || null });
}
