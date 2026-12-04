// earlier revision — named-human admin control for the auto-release path.
// GET  (admin secret) -> status: kill-switch state, cap, table counts.
// POST (admin secret + named approver + action):
//   attach-pod : attach a POD document to a load+escrow (a bare upload; NOT a trigger)
//   issue-link : create a hashed single-use approval token (7d after load posts)
//   kill       : disable auto-release immediately (no redeploy)
//   enable     : re-enable auto-release
// No payment/refund/settle/cancel code here.
import { json, bad, readJson } from "../../lib/respond.js";
import { adminAuthorized } from "../../lib/db.js";
import { config, sha256Hex, newToken } from "../../lib/autorelease.js";
import { p2wpkhScript } from "../../lib/btc/onchain-spend.js";

export async function onRequestGet({ env, request }) {
  if (!(await adminAuthorized(env, request, null))) return bad("admin secret required", 401);
  const cfg = await config(env);
  const counts = {};
  for (const table of ["pod_documents", "approval_tokens", "auto_release_audit", "auto_release_alerts"]) {
    try { counts[table] = (await env.DB.prepare("SELECT COUNT(*) AS n FROM " + table).first()).n; }
    catch (e) { counts[table] = null; }
  }
  let pendingAlerts = null;
  try { pendingAlerts = (await env.DB.prepare("SELECT COUNT(*) AS n FROM auto_release_alerts WHERE delivered=0").first()).n; }
  catch (e) { /* ignore */ }
  let onchainEnabled = "false";
  try {
    for (const r of ((await env.DB.prepare("SELECT key,value FROM auto_release_config").all()).results || []))
      if (r.key === "onchain_release_enabled") onchainEnabled = r.value;
  } catch (e) {}
  const spendKeyPresent = !!(env && env.ESCROW_ONCHAIN_KEY); // boolean only — never the value
  return json({ ok: true, auto_release_enabled: cfg.enabled, cap_usd: cfg.capUsd, counts, pendingAlerts,
    onchain_release_enabled: onchainEnabled, spend_key_present: spendKeyPresent,
    onchain_broadcast_enabled: env.ONCHAIN_BROADCAST_ENABLED === "true" });
}

export async function onRequestPost({ env, request }) {
  const b = await readJson(request) || {};
  if (!(await adminAuthorized(env, request, b))) return bad("admin secret required", 401);
  const approver = String(b.approver || "").trim();
  const action = String(b.action || "");
  if (!approver) return bad("approver name required — a human must be named", 400);

  if (action === "kill" || action === "enable") {
    const val = action === "enable" ? "true" : "false";
    await env.DB.prepare(
      "INSERT INTO auto_release_config (key,value) VALUES ('auto_release_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(val).run();
    await env.DB.prepare(
      "INSERT INTO auto_release_audit (load_id,escrow_id,broker,broker_channel,token_hash,total_amount_usd,cap_usd,release_state,deposit_disposition,created_at) VALUES (0,'',?,'kill-switch',?,0,0,?,?,datetime('now'))"
    ).bind(approver, "", val, JSON.stringify({ action, by: approver })).run();
    return json({ ok: true, action, enabled: val, approver });
  }

  if (action === "attach-pod") {
    const loadId = Number(b.loadId) || null;
    const escrowId = String(b.escrowId || "");
    if (!loadId || !escrowId) return bad("loadId and escrowId required", 400);
    const r = await env.DB.prepare(
      "INSERT INTO pod_documents (load_id,escrow_id,broker,broker_email,pod_reference,rate,pickup_window,delivery_window,created_at) VALUES (?,?,?,?,?,?,?,?,datetime('now'))"
    ).bind(loadId, escrowId, b.broker || null, b.brokerEmail || null, b.podReference || null,
      b.rate == null ? null : Number(b.rate), b.pickupWindow || null, b.deliveryWindow || null).run();
    return json({ ok: true, attached: true, podId: r.meta && r.meta.last_row_id, loadId, escrowId }, 201);
  }

  if (action === "issue-link") {
    const loadId = Number(b.loadId) || null;
    const escrowId = String(b.escrowId || "");
    if (!loadId || !escrowId) return bad("loadId and escrowId required", 400);
    const pod = await env.DB.prepare(
      "SELECT * FROM pod_documents WHERE load_id=? AND escrow_id=? ORDER BY id DESC LIMIT 1"
    ).bind(loadId, escrowId).first();
    if (!pod) return bad("no POD attached for this load+escrow — attach it first", 404);
    const post = await env.DB.prepare("SELECT created_at FROM posts WHERE id=?").bind(loadId).first();
    if (!post) return bad("load not found", 404);
    const token = newToken();
    const tokenHash = await sha256Hex(token);
    const exp = await env.DB.prepare("SELECT datetime(?, '+7 days') AS exp").bind(post.created_at).first();
    await env.DB.prepare(
      "INSERT INTO approval_tokens (token_hash,load_id,escrow_id,broker_email,pod_id,expires_at,created_at,rail) VALUES (?,?,?,?,?,?,datetime('now'),?)"
    ).bind(tokenHash, loadId, escrowId, pod.broker_email || null, pod.id, exp.exp,
      b.rail === "onchain" ? "onchain" : "lightning").run();
    return json({ ok: true, issued: true, token, rail: b.rail === "onchain" ? "onchain" : "lightning",
      path: (b.rail === "onchain" ? "/api/escrow/onchain-approve/" : "/api/escrow/approve/") + token,
      expiresAt: exp.exp,
      note: "Named human emails this single-use link to the broker's known address. Token stored hashed, never logged." }, 201);
  }

  if (action === "onchain-enable" || action === "onchain-kill") {
    const val = action === "onchain-enable" ? "true" : "false";
    await env.DB.prepare(
      "INSERT INTO auto_release_config (key,value) VALUES ('onchain_release_enabled',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value"
    ).bind(val).run();
    await env.DB.prepare(
      "INSERT INTO auto_release_audit (load_id,escrow_id,broker,broker_channel,token_hash,total_amount_usd,cap_usd,release_state,deposit_disposition,created_at) VALUES (0,'',?,'onchain-kill-switch',?,0,0,?,?,datetime('now'))"
    ).bind(approver, "", val, JSON.stringify({ action, by: approver })).run();
    return json({ ok: true, action, onchain_release_enabled: val, approver });
  }

  if (action === "mark-onchain") {
    const escrowId = String(b.escrowId || "");
    if (!escrowId) return bad("escrowId required", 400);
    const esc = await env.DB.prepare("SELECT id,load_id,state,rail FROM escrow WHERE id=?").bind(escrowId).first();
    if (!esc) return bad("escrow not found", 404);
    if (!["funded", "held"].includes(esc.state))
      return bad("escrow must be funded/held before it can be marked on-chain", 409);
    if (esc.rail !== "lightning") return bad("escrow already marked " + esc.rail, 409);
    // P2WPKH format validation only. A named human must independently complete
    // the runbook's four-step validation for every outbound address before use.
    try {
      p2wpkhScript(b.carrierAddress);
      p2wpkhScript(b.returnAddress);
      p2wpkhScript(b.changeAddress);
    } catch (e) { return bad("carrierAddress, returnAddress and changeAddress must all be valid 20-byte P2WPKH (v0) addresses", 400); }
    await env.DB.prepare(
      "UPDATE escrow SET rail='onchain', carrier_address=?, return_address=?, change_address=? WHERE id=? AND rail='lightning'"
    ).bind(String(b.carrierAddress).trim(), String(b.returnAddress).trim(), String(b.changeAddress).trim(), escrowId).run();
    return json({ ok: true, marked: true, escrowId, loadId: esc.load_id, approver,
      note: "Metadata only. No key, no spend, no broadcast. Runbook four-step address validation remains a named-human step." });
  }

  return bad("action must be attach-pod, issue-link, kill, enable, mark-onchain, onchain-enable or onchain-kill", 400);
}
