// TLC Ops earlier revision — PHASE 1 on-chain release trigger.
// GET /api/escrow/onchain-approve/<token>
//
// This is the SEPARATE on-chain trigger. The existing Lightning approval route
// (approve/[token].js) and release.js / lnd.js — including every settle/cancel
// call site — are byte-identical and untouched. A bare POD upload never reaches
// this route.
//
// On a valid broker approval for an ON-CHAIN escrow row this:
//   1. runs the earlier revision gates + on-chain checks (evaluateOnchainApproval),
//   2. atomically consumes the single-use token + writes the named-channel
//      human-release decision row (same as earlier revision),
//   3. builds + signs ONE segwit transaction paying the carrier AND returning
//      the deposit (plus change to the dedicated wallet) — offline, no network
//      in buildSignedPayout,
//   4. broadcasts ONLY if an operator has explicitly enabled broadcast AND the
//      spend key is present. Both are OFF by default (this brief never sets
//      them). No mainnet broadcast, no test-send, no carrier contact.
//   5. writes the same audit row + the operator alert outbox + records the txid.
//
// The key is read only from env via keyFromEnv() and never appears in a
// response, log, board line or error message.

import { json } from "../../../lib/respond.js";
import { sha256Hex } from "../../../lib/autorelease.js";
import { evaluateOnchainApproval, keyFromEnv, fetchUtxos, buildSignedPayout, broadcast } from "../../../lib/btc/onchain-spend.js";

export async function onRequestGet({ env, request, params }) {
  const token = String(params.token || "");
  if (!/^[0-9a-f]{64}$/.test(token)) return json({ ok: false, held: true, reason: "invalid approval link" }, 400);
  const tokenHash = await sha256Hex(token);

  const ev = await evaluateOnchainApproval(env, tokenHash);
  if (ev.decision !== "release")
    return json({ ok: false, held: true, autoRelease: false, reason: ev.reason }, 200);

  const { t, esc, pod, dep, carrierUsd, depUsd, totalUsd, onchain } = ev.ctx;

  // ATOMIC single-use consume (same pattern as earlier revision).
  const upd = await env.DB.prepare(
    "UPDATE approval_tokens SET consumed=1, consumed_at=datetime('now'), outcome='presented' WHERE token_hash=? AND consumed=0"
  ).bind(tokenHash).run();
  if (!(upd.meta && upd.meta.changes === 1))
    return json({ ok: false, held: true, autoRelease: false, reason: "approval token already used (single-use)" }, 200);

  // Named-channel audit decision row that the release gate requires.
  const approver = "broker approval via single-use email link (" + (t.broker_email || "broker") + ")";
  await env.DB.prepare(
    "INSERT INTO escrow_releases (escrow_id,load_id,approver,decision,note,created_at) VALUES (?,?,?,'release',?,datetime('now'))"
  ).bind(t.escrow_id, t.load_id, approver,
    "broker POD approval (on-chain); POD ref " + (pod.pod_reference || "n/a")).run();

  // Read the key from env ONLY (fails closed), then build+sign offline.
  let keyBytes, utxos, built;
  try {
    keyBytes = await keyFromEnv(env);
    utxos = await fetchUtxos(onchain.changeAddress, env); // configured explorer; stubbed in offline tests
    built = await buildSignedPayout({
      utxos,
      carrierAddress: onchain.carrierAddress, carrierSats: onchain.carrierSats,
      depositReturnAddress: onchain.depositReturnAddress, depositReturnSats: onchain.depositReturnSats,
      changeAddress: onchain.changeAddress,
      feeRateSatsPerVb: Number(env.ONCHAIN_FEE_RATE || 2),
      keyBytes,
    });
  } catch (e) {
    await env.DB.prepare("UPDATE approval_tokens SET outcome='build_error' WHERE token_hash=?").bind(tokenHash).run();
    // Do NOT echo the error text: it could describe the key material.
    return json({ ok: false, held: true, autoRelease: false, reason: "on-chain payout could not be built — held for human" }, 200);
  }

  // Broadcast is gated OFF by default. No mainnet send in this brief.
  const sent = await broadcast(built.rawHex, env);
  const now = new Date().toISOString();
  const released = sent.broadcast === true;
  const state = released ? "released" : "signed_not_broadcast";

  if (released)
    await env.DB.prepare("UPDATE escrow SET state='released', released_at=datetime('now'), approver=?, release_note=?, onchain_txid=? WHERE id=?")
      .bind(approver, "broker approval (on-chain)", built.txid, t.escrow_id).run();
  else
    await env.DB.prepare("UPDATE escrow SET onchain_txid=?, release_note=? WHERE id=?")
      .bind(built.txid, "built+signed, NOT broadcast (broadcast disabled)", t.escrow_id).run();

  // Same instant alert + audit row shape as earlier revision (the operator: board + email).
  const disp = { carrierSats: built.carrierSats, depositReturnSats: built.depositReturnSats,
    changeSats: built.changeSats, feeSats: built.feeSats, inputs: built.inputs,
    broadcast: released, txid: built.txid };
  const line = (released ? "ONCHAIN-AUTO-RELEASE" : "ONCHAIN-SIGNED-NOT-BROADCAST") +
    " | load " + t.load_id + " | escrow " + t.escrow_id +
    " | carrier " + built.carrierSats + " sats ($" + Number(carrierUsd).toFixed(2) + ")" +
    " | deposit returned " + built.depositReturnSats + " sats ($" + Number(depUsd).toFixed(2) + ")" +
    " | total $" + Number(totalUsd).toFixed(2) + " (cap $" + ev.cfg.capUsd + ")" +
    " | broker " + (pod.broker || t.broker_email || "unknown") + " via single-use email link" +
    " | POD " + (pod.pod_reference || "n/a") + " | txid " + built.txid + " | " + now;

  const ar = await env.DB.prepare(
    "INSERT INTO auto_release_audit (load_id,escrow_id,broker,broker_channel,token_hash,carrier_amount_sats,carrier_amount_usd,deposit_amount_sats,total_amount_usd,cap_usd,pod_reference,release_state,deposit_disposition,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  ).bind(t.load_id, t.escrow_id, pod.broker || t.broker_email || null, "single-use email link (on-chain)",
    tokenHash, built.carrierSats, carrierUsd, built.depositReturnSats, totalUsd, ev.cfg.capUsd,
    pod.pod_reference || null, state, JSON.stringify(disp), now).run();
  const auditId = ar.meta && ar.meta.last_row_id;
  await env.DB.prepare("INSERT INTO auto_release_alerts (audit_id,line,created_at) VALUES (?,?,?)")
    .bind(auditId || 0, line, now).run();
  await env.DB.prepare("UPDATE approval_tokens SET outcome=? WHERE token_hash=?")
    .bind(released ? "released" : "signed_not_broadcast", tokenHash).run();

  return json({
    ok: true, autoRelease: released, state, txid: built.txid,
    approver, carrierSats: built.carrierSats, depositReturnSats: built.depositReturnSats,
    totalUsd: Number(totalUsd.toFixed(2)), capUsd: ev.cfg.capUsd,
    broker: pod.broker || t.broker_email || null, podReference: pod.pod_reference || null,
    auditId: auditId || null, alert: line, broadcast: released,
    note: released ? undefined : "Transaction built and signed offline but NOT broadcast (broadcast disabled). Manual broadcast by a named human.",
  }, 200);
}
