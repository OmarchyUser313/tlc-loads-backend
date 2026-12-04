// earlier revision — the VERIFIED trigger: the broker's single-use emailed link.
// GET /api/escrow/approve/<token>. A bare POD upload never reaches release.
// All checks run in evaluateApproval(); release itself is delegated to the
// EXISTING release path with an injected admin secret + a named-channel audit
// row — NO new settle/cancel/refund code lives here.
import { json, bad } from "../../../lib/respond.js";
import { sha256Hex, evaluateApproval } from "../../../lib/autorelease.js";
import { onRequestPost as releasePost } from "../release.js";

export async function onRequestGet({ env, params }) {
  const token = String(params.token || "");
  if (!/^[0-9a-f]{64}$/.test(token)) return bad("invalid approval link", 400);
  const tokenHash = await sha256Hex(token);

  const ev = await evaluateApproval(env, tokenHash);
  if (ev.decision !== "release")
    return json({ ok: false, held: true, autoRelease: false, reason: ev.reason }, 200);

  const { t, esc, pod, dep, carrierUsd, depUsd, totalUsd } = ev.ctx;

  // ATOMIC single-use consume. If two clicks race, only one flips the row.
  const upd = await env.DB.prepare(
    "UPDATE approval_tokens SET consumed=1, consumed_at=datetime('now'), outcome='presented' WHERE token_hash=? AND consumed=0"
  ).bind(tokenHash).run();
  if (!(upd.meta && upd.meta.changes === 1))
    return json({ ok: false, held: true, autoRelease: false, reason: "approval token already used (single-use)" }, 200);

  // Named-channel audit row: this is the decision the existing release gate
  // requires. Written BEFORE the release call; the broker's verified approval
  // IS the named decision (broker channel + address), not an anonymous click.
  const approver = "broker approval via single-use email link (" + (t.broker_email || "broker") + ")";
  await env.DB.prepare(
    "INSERT INTO escrow_releases (escrow_id,load_id,approver,decision,note,created_at) VALUES (?,?,?,'release',?,datetime('now'))"
  ).bind(t.escrow_id, t.load_id, approver,
    "broker POD approval; POD ref " + (pod.pod_reference || "n/a")).run();

  // EXACT existing release path — one request settles the hold AND returns the
  // deposit (postCompletionDepositDisposition runs inside release.js).
  const internal = new Request("https://internal.tlc/escrow/release", {
    method: "POST",
    headers: { "content-type": "application/json", "x-admin-secret": String(env.ADMIN_SECRET || "") },
    body: JSON.stringify({ id: t.escrow_id, decision: "release", secret: env.ADMIN_SECRET || "" }),
  });
  let relResp, relBody;
  try {
    relResp = await releasePost({ env, request: internal });
    relBody = await relResp.json().catch(() => ({}));
  } catch (e) {
    await env.DB.prepare("UPDATE approval_tokens SET outcome='release_error' WHERE token_hash=?").bind(tokenHash).run();
    return json({ ok: false, held: true, autoRelease: false, reason: "release path error — held for human" }, 200);
  }
  if (relResp.status !== 200 || relBody.state !== "released") {
    await env.DB.prepare("UPDATE approval_tokens SET outcome='release_refused' WHERE token_hash=?").bind(tokenHash).run();
    return json({ ok: false, held: true, autoRelease: false,
      reason: "release path refused — held for human", release: relBody }, 200);
  }

  // Success: audit row + one alert outbox row, in the same D1. The external poller
  // turns the outbox row into one board line + one email to the operator.
  const disp = relBody.depositDisposition || {};
  const now = new Date().toISOString();
  const line = "AUTO-RELEASE | load " + t.load_id + " | escrow " + t.escrow_id +
    " | carrier " + esc.amount_sats + " sats ($" + Number(carrierUsd).toFixed(2) + ")" +
    " | deposit returned " + (dep ? dep.amount_sats : 0) + " sats ($" + Number(depUsd).toFixed(2) + ")" +
    " | total $" + Number(totalUsd).toFixed(2) + " (cap $" + ev.cfg.capUsd + ")" +
    " | broker " + (pod.broker || t.broker_email || "unknown") + " via single-use email link" +
    " | POD " + (pod.pod_reference || "n/a") + " | " + now;

  const ar = await env.DB.prepare(
    "INSERT INTO auto_release_audit (load_id,escrow_id,broker,broker_channel,token_hash,carrier_amount_sats,carrier_amount_usd,deposit_amount_sats,total_amount_usd,cap_usd,pod_reference,release_state,deposit_disposition,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(t.load_id, t.escrow_id, pod.broker || t.broker_email || null, "single-use email link",
    tokenHash, esc.amount_sats, carrierUsd, dep ? dep.amount_sats : 0, totalUsd, ev.cfg.capUsd,
    pod.pod_reference || null, relBody.state, JSON.stringify(disp), now).run();
  const auditId = ar.meta && ar.meta.last_row_id;
  await env.DB.prepare("INSERT INTO auto_release_alerts (audit_id,line,created_at) VALUES (?,?,?)")
    .bind(auditId || 0, line, now).run();
  await env.DB.prepare("UPDATE approval_tokens SET outcome='released' WHERE token_hash=?").bind(tokenHash).run();

  return json({
    ok: true, autoRelease: true, state: relBody.state, approver: relBody.approver,
    carrierAmountSats: esc.amount_sats, depositAmountSats: dep ? dep.amount_sats : 0,
    depositDisposition: disp, totalUsd: Number(totalUsd.toFixed(2)), capUsd: ev.cfg.capUsd,
    broker: pod.broker || t.broker_email || null, podReference: pod.pod_reference || null,
    auditId: auditId || null, alert: line,
  }, 200);
}
