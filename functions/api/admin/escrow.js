// the operator's audit export. Never returns the preimage.
import { json, bad } from "../../lib/respond.js";
import { adminAuthorized } from "../../lib/db.js";
export async function onRequestGet({ env, request }) {
  if (!(await adminAuthorized(env, request, null))) return bad("admin secret required", 401);
  const escrows = await env.DB.prepare("SELECT id,load_id,payment_hash,amount_sats,state,cltv_expiry,created_at,funded_at,released_at,approver,release_note FROM escrow ORDER BY created_at DESC LIMIT 200").all();
  const releases = await env.DB.prepare("SELECT * FROM escrow_releases ORDER BY id DESC LIMIT 200").all();
  const payments = await env.DB.prepare("SELECT * FROM btc_payments ORDER BY created_at DESC LIMIT 200").all();
  return json({ ok: true, escrows: escrows.results || [], releases: releases.results || [], payments: payments.results || [] });
}
