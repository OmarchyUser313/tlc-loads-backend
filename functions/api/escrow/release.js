// NO autonomous money movement. Requires admin secret AND an unconsumed
// human-release audit row matching the decision. Disputed state freezes both.
import { json, bad, readJson } from "../../lib/respond.js";
import { adminAuthorized } from "../../lib/db.js";
import { settle, cancel } from "../../escrow/lnd.js";
import { decryptPreimage } from "../../lib/crypto.js";
import { postCompletionDepositDisposition } from "../../lib/deposit.js";
import { prepareExpressPayout, ledgerEntryFields, computeEntryHash, reconcileGrossCents, preflightExpressLedger } from "../../lib/express-payout.js";

const LOCK_TTL_MS = 5 * 60 * 1000;

function isUniqueConflict(e) {
  const code = String((e && e.code) || "").toLowerCase();
  const msg = String((e && e.message) || e || "").toLowerCase();
  if (code === "sqlite_constraint_primarykey" || code === "sqlite_constraint_unique") return true;
  return ["unique constraint failed", "primary key constraint failed",
    "sqlite_constraint_primarykey", "sqlite_constraint_unique"].some(marker => msg.includes(marker));
}

async function latestLedgerHash(env, escrowId) {
  const last = await env.DB.prepare("SELECT entry_hash FROM express_split_ledger WHERE escrow_id=? ORDER BY id DESC LIMIT 1").bind(escrowId).first();
  return last ? last.entry_hash : "";
}

async function releaseLock(env, escrowId, auditId) {
  await env.DB.prepare("DELETE FROM escrow_release_locks WHERE escrow_id=? AND audit_id=? AND state='in_progress'").bind(escrowId, auditId).run();
}

async function acquireExpressLock(env, b, audit, decision, now) {
  const t = now || new Date();
  const nowIso = t.toISOString();
  const expiresAt = new Date(t.getTime() + LOCK_TTL_MS).toISOString();
  let existing;
  try {
    existing = await env.DB.prepare("SELECT escrow_id,audit_id,state,expires_at FROM escrow_release_locks WHERE escrow_id=?").bind(b.id).first();
  } catch (e) {
    return { ok: false, status: 500, error: "express release lock unavailable — settlement refused" };
  }
  if (existing) {
    if (existing.state === "settled" || existing.expires_at > nowIso) {
      return { ok: false, status: 409, error: "express release already in progress or settled" };
    }
    let last;
    try {
      last = await env.DB.prepare("SELECT event_status FROM express_split_ledger WHERE escrow_id=? ORDER BY id DESC LIMIT 1").bind(b.id).first();
    } catch (e) {
      return { ok: false, status: 500, error: "express release lock unavailable — settlement refused" };
    }
    if (last && last.event_status === "settled") {
      return { ok: false, status: 409, error: "express release already in progress or settled" };
    }
    if (last && last.event_status === "attempted" && b.reclaim_stale_lock !== true) {
      return { ok: false, status: 409, error: "stale lock has an unclosed attempt — operator verification and reclaim_stale_lock=true required" };
    }
    try {
      await env.DB.prepare("DELETE FROM escrow_release_locks WHERE escrow_id=? AND state='in_progress' AND expires_at<=?")
        .bind(b.id, nowIso).run();
    } catch (e) {
      return { ok: false, status: 500, error: "express release lock unavailable — settlement refused" };
    }
  }
  try {
    await env.DB.prepare("INSERT INTO escrow_release_locks (escrow_id,audit_id,decision,state,locked_at,expires_at) VALUES (?,?,?,'in_progress',?,?)")
      .bind(b.id, audit.id, decision, nowIso, expiresAt).run();
    return { ok: true };
  } catch (e) {
    if (isUniqueConflict(e)) return { ok: false, status: 409, error: "express release already in progress or settled" };
    return { ok: false, status: 500, error: "express release lock unavailable — settlement refused" };
  }
}

async function appendExpressLedger(env, ctx, fees, eventStatus, prevHash, settlementRef) {
  const createdAt = new Date().toISOString();
  const rowCtx = settlementRef ? { ...ctx, txidOrSettleIndex: settlementRef } : ctx;
  const fields = ledgerEntryFields(rowCtx, fees, prevHash, "", createdAt, eventStatus);
  fields.entry_hash = await computeEntryHash(prevHash, fields);
  await env.DB.prepare("INSERT INTO express_split_ledger (escrow_id,load_id,gross_cents,express_fee_cents,carrier_net_cents,dispatch_invoice_ref,network_fee_cents,rail,txid_or_settle_index,approver,created_at,event_status,prev_hash,entry_hash) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(fields.escrow_id, fields.load_id, fields.gross_cents, fields.express_fee_cents,
      fields.carrier_net_cents, fields.dispatch_invoice_ref, fields.network_fee_cents,
      fields.rail, fields.txid_or_settle_index, fields.approver, fields.created_at,
      fields.event_status, fields.prev_hash, fields.entry_hash).run();
  return fields;
}

export async function onRequestPost({ env, request }) {
  const b = await readJson(request);
  if (!(await adminAuthorized(env, request, b))) return bad("admin secret required", 401);
  if (!b || !b.id) return bad("escrow id required");
  const decision = b.decision === "refund" ? "refund" : "release";
  const expressRequested = b.express === true || b.expressPayout === true;
  if (expressRequested && decision !== "release") return bad("express payout requires a release decision", 403);
  if (expressRequested) {
    try {
      const settledLock = await env.DB.prepare("SELECT escrow_id FROM escrow_release_locks WHERE escrow_id=? AND state='settled'").bind(b.id).first();
      if (settledLock) return bad("express release already in progress or settled", 409);
    } catch (e) {
      return bad("express release lock unavailable — settlement refused", 500);
    }
  }
  // F2: escrow_approved lives on posts, never on escrow. LEFT JOIN preserves
  // an escrow row if its post is missing; non-Express release still works and
  // Express fail-closes on null approval instead of turning this into a 404.
  const row = await env.DB.prepare("SELECT e.id,e.load_id,e.payment_hash,e.amount_sats,e.state,e.preimage,e.approver,e.release_note,p.escrow_approved FROM escrow e LEFT JOIN posts p ON p.id=e.load_id WHERE e.id=?").bind(b.id).first();
  if (!row) return bad("escrow record not found", 404);
  const audit = await env.DB.prepare("SELECT id,approver FROM escrow_releases WHERE escrow_id=? AND decision=? AND consumed=0 ORDER BY id DESC LIMIT 1").bind(b.id, decision).first();
  if (!audit) return bad("no matching human-release decision — settlement refused", 403);
  // earlier revision: optional Express argument on this SAME admin release path.
  // Fail closed with 403 before any DB write, settle() or cancel() when any
  // funded-escrow-only condition is absent. Never a standalone pay endpoint.
  let express = null;
  let ledgerContext = null;
  if (expressRequested) {
    // WARN-3: gross comes from the server-side posts.rate for this exact load.
    const post = await env.DB.prepare("SELECT id,rate FROM posts WHERE id=?").bind(row.load_id).first();
    const reconciled = reconcileGrossCents(post, b.gross_cents);
    if (!reconciled.ok) return bad("express payout refused — " + reconciled.reason, 403);
    ledgerContext = {
      env,
      escrow: row,
      loadId: row.load_id,
      escrowMock: env.LND_MOCK === "true",
      audit,
      grossCents: reconciled.grossCents,
      podVerified: b.pod_verified === true,
      podTokenConsumed: b.pod_token_consumed === true,
      carrierOptIn: b.express_opt_in === true,
      feeDisclosureAccepted: b.fee_disclosure_accepted === true,
      payoutAddressVerified: b.payout_address_verified === true,
      payoutAddressChanged: b.payout_address_changed === true,
      dispatchInvoiceRef: b.dispatch_invoice_ref,
      networkFeeCents: b.network_fee_cents,
      rail: b.rail,
      txidOrSettleIndex: b.txid_or_settle_index,
    };
    const prepared = prepareExpressPayout(ledgerContext);
    if (!prepared.eligible) return bad("express payout refused — " + prepared.reason, prepared.status || 403);
    // WARN-4: validate every append-only constraint and hash input before any
    // audit consume, ledger INSERT or settlement call.
    const preflight = preflightExpressLedger(ledgerContext, prepared);
    if (!preflight.ok) return bad("express payout refused — " + preflight.reason, preflight.status || 403);
    let already;
    try {
      already = await env.DB.prepare("SELECT id FROM express_split_ledger WHERE escrow_id=? AND event_status='settled' LIMIT 1").bind(row.id).first();
    } catch (e) {
      return bad("express release ledger unavailable — settlement refused", 500);
    }
    if (already) return bad("express payout already settled for this escrow", 409);
    express = prepared;
  }
  if (row.state === "disputed") return bad("disputed escrow is frozen — no release or refund", 403);
  // TERMINAL-STATE GUARD: a finished escrow can never be released or refunded again.
  // Must run BEFORE any LND call and before any DB write — a leftover
  // unconsumed audit row on a cancelled/released escrow must not trigger a
  // second settle/cancel or rewrite state/timestamps (earlier revision).
  if (["released", "cancelled", "expired"].includes(row.state))
    return bad("escrow is already " + row.state + " — no release or refund", 409);
  // earlier revision: decrypt INSIDE the Worker, before consuming the audit row and before
  // any node call. Plaintext lives only in this local variable; it is never
  // logged, returned, or placed in an error message. Bad key/format fails closed.
  let preimageHex = null;
  if (decision === "release") {
    try { preimageHex = await decryptPreimage(row.preimage, env); }
    catch (e) { return bad("escrow preimage could not be decrypted — settlement refused", 500); }
    if (!/^[0-9a-fA-F]{64}$/.test(preimageHex || ""))
      return bad("escrow preimage invalid — settlement refused", 500);
  }
  let ledgerHash = null;
  let attemptedHash = null;
  if (express) {
    const lock = await acquireExpressLock(env, b, audit, decision);
    if (!lock.ok) return bad(lock.error, lock.status);
    try {
      const attempted = await appendExpressLedger(env, ledgerContext, express, "attempted", await latestLedgerHash(env, row.id), null);
      attemptedHash = attempted.entry_hash;
    } catch (e) {
      let pending = false;
      try { await releaseLock(env, b.id, audit.id); } catch (le) { pending = true; }
      return bad("express ledger attempt write failed — settlement refused" + (pending ? " lock_cleanup_pending=true" : ""), 500);
    }
  }
  let settlementRef = null;
  try {
    if (decision === "release") {
      const settled = await settle(env, { preimageHex, paymentHash: row.payment_hash });
      settlementRef = (settled && (settled.txid || settled.settleIndex || settled.paymentHash)) || row.payment_hash;
    } else await cancel(env, { paymentHash: row.payment_hash });
  } catch (e) {
    if (express) {
      try { await appendExpressLedger(env, ledgerContext, express, "failed", attemptedHash, null); }
      catch (le) {
        let pending = false;
        try { await releaseLock(env, b.id, audit.id); } catch (le2) { pending = true; }
        return bad("LND call failed and failure ledger append failed" + (pending ? " lock_cleanup_pending=true" : ""), 502);
      }
      let pending = false;
      try { await releaseLock(env, b.id, audit.id); } catch (le) { pending = true; }
      return bad("LND call failed" + (pending ? " lock_cleanup_pending=true" : ""), 502);
    }
    return bad("LND call failed", 502);
  }
  const state = decision === "release" ? "released" : "cancelled";
  // Settlement has succeeded. Never retry it. Attempt every independent
  // post-settle write so one D1 failure does not skip the others, then return
  // one structured reconciliation payload naming the first failed step.
  const failedSteps = [];
  const postSettleStep = async (name, fn) => {
    try { await fn(); } catch (e) { failedSteps.push(name); }
  };
  await postSettleStep("audit_consume", () =>
    env.DB.prepare("UPDATE escrow_releases SET consumed=1 WHERE id=?").bind(audit.id).run());
  await postSettleStep("escrow_update", () =>
    env.DB.prepare("UPDATE escrow SET state=?, preimage=NULL, released_at=datetime('now'), approver=?, release_note=? WHERE id=?")
      .bind(state, audit.approver, "approved by " + audit.approver, b.id).run());
  await postSettleStep("btc_payments_update", () =>
    env.DB.prepare("UPDATE btc_payments SET status=?, settled_at=datetime('now') WHERE id=?").bind(state, b.id).run());
  if (express) {
    await postSettleStep("lock_state_update", () =>
      env.DB.prepare("UPDATE escrow_release_locks SET state='settled', locked_at=? WHERE escrow_id=? AND audit_id=?")
        .bind(new Date().toISOString(), b.id, audit.id).run());
    await postSettleStep("settled_ledger", async () => {
      const settled = await appendExpressLedger(env, ledgerContext, express, "settled", attemptedHash, settlementRef);
      ledgerHash = settled.entry_hash;
    });
  }
  if (failedSteps.length) {
    const step = failedSteps[0];
    const reportedEscrowState = failedSteps.includes("escrow_update") ? "unknown" : state;
    const reportedLockState = express ? (failedSteps.includes("lock_state_update") ? "unknown" : "settled") : null;
    const detail = "escrow_id=" + row.id + " settlement_ref=" + settlementRef +
      " attempted_hash=" + (express ? attemptedHash : "") + " escrow_state=" + reportedEscrowState +
      " lock_state=" + (reportedLockState || "") + " failed_step=" + step +
      " reconciliation_required=true";
    return json({
      ok: false,
      reconciliation_required: true,
      escrow_id: row.id,
      settlement_ref: settlementRef,
      attempted_hash: express ? attemptedHash : null,
      failed_step: step,
      failed_steps: failedSteps,
      escrow_state: reportedEscrowState,
      lock_state: reportedLockState,
      error: "LND settled but post-settle state write failed — " + detail +
        " — operator reconciliation required; do not retry",
    }, 500);
  }
  // earlier revision "returned": when this escrow ends (released or cancelled), mark the
  // deposit refund due with amount + paying address. No payment is sent.
  let depositDisposition = { marked: false };
  try {
    depositDisposition = await postCompletionDepositDisposition(env, {
      loadId: row.load_id, note: "escrow " + state + " — deposit returned",
    });
  } catch (e) { /* never let the marking block the settled response */ }
  return json({ ok: true, id: b.id, state, approver: audit.approver, decision, humanGate: "audit row consumed", depositDisposition,
    express: express ? { expressFeeCents: express.expressFeeCents, carrierNetCents: express.carrierNetCents, ledgerHash } : null });
}
