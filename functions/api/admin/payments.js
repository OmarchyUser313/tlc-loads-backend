import { json, bad } from "../../lib/respond.js";
import { adminAuthorized } from "../../lib/db.js";
export async function onRequestGet({ env, request }) {
  if (!(await adminAuthorized(env, request, null))) return bad("admin secret required", 401);
  const rs = await env.DB.prepare("SELECT id,load_id,provider,amount_sats,hash,address,status,created_at,settled_at,txid FROM btc_payments ORDER BY created_at DESC LIMIT 200").all();
  return json({ ok: true, payments: rs.results || [] });
}
