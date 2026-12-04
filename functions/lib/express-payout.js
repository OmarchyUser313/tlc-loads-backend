// earlier revision — Express Payout Option B (approved 2.5%, $2 floor, $50 cap).
// Pure, integer-cents math and fail-closed eligibility. No money movement,
// no settlement call, no database access, no secret read. Never deduct the
// separately invoiced operator dispatch fee from a release/payout instruction.

export const EXPRESS_RATE_NUM = 25;
export const EXPRESS_RATE_DEN = 1000;
export const EXPRESS_FLOOR_CENTS = 200;
export const EXPRESS_CAP_CENTS = 5000;
export const DISPATCH_RATE_NUM = 6;
export const DISPATCH_RATE_DEN = 100;
export const MAX_DISPATCH_REF_LEN = 128;
export const MAX_APPROVER_LEN = 128;

export function halfUp(n, d) {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || d <= 0) {
    throw new Error("halfUp requires positive safe integers");
  }
  const N = BigInt(n);
  const D = BigInt(d);
  return Number((2n * N + D) / (2n * D));
}

export function parsePositiveCents(value) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) return null;
  return value;
}

export function expressFees(grossCents) {
  const gross = parsePositiveCents(grossCents);
  if (gross === null) throw new Error("gross must be positive integer cents");
  const rawFeeCents = halfUp(gross * EXPRESS_RATE_NUM, EXPRESS_RATE_DEN);
  const expressFeeCents = Math.min(Math.max(rawFeeCents, EXPRESS_FLOOR_CENTS), EXPRESS_CAP_CENTS);
  const carrierNetCents = gross - expressFeeCents;
  const dispatchSeparateCents = halfUp(gross * DISPATCH_RATE_NUM, DISPATCH_RATE_DEN);
  // Informational economic view ONLY. Never used as an on-rail payout amount.
  const carrierNetLoad2PlusEconomic = carrierNetCents - dispatchSeparateCents;
  return {
    grossCents: gross,
    rawFeeCents,
    expressFeeCents,
    carrierNetCents,
    dispatchSeparateCents,
    carrierNetLoad2PlusEconomic,
  };
}

export function isExpressPayoutEnabled(env) {
  return !!(env && env.EXPRESS_PAYOUT_ENABLED === "true");
}

const DENIED_STATES = new Set([
  "created", "pending", "unfunded", "expired", "disputed", "cancelled", "released", "paid", "failed",
]);

// Pure eligibility evaluator. Every false branch returns HTTP 403 with a
// stable reason; no caller side effects occur here.
export function evaluateExpressEligibility(ctx) {
  const c = ctx || {};
  const deny = reason => ({ eligible: false, status: 403, reason });
  if (!isExpressPayoutEnabled(c.env)) return deny("express payout disabled");
  if (c.killSwitch === true || (c.env && c.env.EXPRESS_PAYOUT_KILL_SWITCH === "true")) {
    return deny("express payout kill switch engaged");
  }
  if (!c.escrow || c.escrow.load_id !== c.loadId) return deny("no escrow row for this load");
  if (DENIED_STATES.has(c.escrow.state)) return deny("escrow state not eligible");
  if (c.escrow.state !== "funded" && c.escrow.state !== "held") return deny("escrow state not eligible");
  if (c.escrowMock === true || (c.env && c.env.LND_MOCK === "true")) return deny("mock escrow cannot pay out");
  if (c.escrow.escrow_approved !== 1) return deny("escrow not approved");
  if (c.podVerified !== true) return deny("POD not verified");
  if (c.podTokenConsumed === true) return deny("POD token already consumed");
  if (parsePositiveCents(c.grossCents) === null || c.grossCents <= 200) {
    return deny("gross too small for positive carrier net");
  }
  if (c.dispatchInvoiceRef != null && (
    typeof c.dispatchInvoiceRef !== "string" ||
    c.dispatchInvoiceRef.length > MAX_DISPATCH_REF_LEN ||
    /[\x00-\x1f\x7f]/.test(c.dispatchInvoiceRef)
  )) return deny("invalid dispatch invoice reference");
  if (c.carrierOptIn !== true || c.feeDisclosureAccepted !== true) return deny("missing opt-in or fee disclosure");
  if (c.payoutAddressVerified !== true) return deny("payout address not verified");
  if (c.payoutAddressChanged === true) return deny("payout address newly changed");
  if (!c.audit || !c.audit.approver) return deny("no named audit row");
  return { eligible: true };
}

// Pure "prepare" step for the existing admin release route. Returns fees only
// on the eligible path; callers must 403 and stop before any write/settle.
export function prepareExpressPayout(ctx) {
  const decision = evaluateExpressEligibility(ctx);
  if (!decision.eligible) return decision;
  const fees = expressFees(ctx.grossCents);
  return { eligible: true, ...fees };
}

// WARN-3: the authoritative gross linehaul is the server-side posts.rate for
// the exact load. Never accept an unverified arbitrary body amount.
export function reconcileGrossCents(post, requested) {
  // posts.rate is integer DOLLARS in schema.sql:9 / migration 0004 / board-ui.js.
  const rate = post && post.rate;
  if (!Number.isInteger(rate) || rate <= 0 || rate > 100000000) {
    return { ok: false, status: 403, reason: "server-side gross amount missing or invalid" };
  }
  const grossCents = rate * 100;
  if (!Number.isSafeInteger(grossCents)) {
    return { ok: false, status: 403, reason: "server-side gross amount overflow" };
  }
  if (requested !== undefined && requested !== null && requested !== "") {
    if (!Number.isSafeInteger(requested) || requested !== grossCents) {
      return { ok: false, status: 403, reason: "gross amount mismatch" };
    }
  }
  return { ok: true, grossCents };
}

// WARN-4: preflight every append-only constraint BEFORE any audit consume or
// settlement. Returns {ok:false,status:403,reason} on any unusable field.
export function canRecordSettled(rows, escrowId) {
  return !(rows || []).some(r => r.escrow_id === escrowId && r.event_status === "settled");
}

export function preflightExpressLedger(ctx, fees) {
  const fail = reason => ({ ok: false, status: 403, reason });
  if (!fees || !Number.isSafeInteger(fees.grossCents) || fees.grossCents <= 200) return fail("gross below positive-net floor");
  if (!Number.isSafeInteger(fees.expressFeeCents) || fees.expressFeeCents < 200 || fees.expressFeeCents > 5000) return fail("fee out of bounds");
  if (!Number.isSafeInteger(fees.carrierNetCents) || fees.carrierNetCents <= 0) return fail("carrier net must be positive");
  if (!ctx.escrow || !ctx.escrow.id || !ctx.loadId) return fail("escrow identity missing");
  if (!ctx.audit || typeof ctx.audit.approver !== "string" || !ctx.audit.approver || ctx.audit.approver.length > MAX_APPROVER_LEN) return fail("audit approver invalid");
  if (ctx.dispatchInvoiceRef != null && (typeof ctx.dispatchInvoiceRef !== "string" || ctx.dispatchInvoiceRef.length > MAX_DISPATCH_REF_LEN || /[\x00-\x1f\x7f]/.test(ctx.dispatchInvoiceRef))) return fail("dispatch reference invalid");
  if (ctx.networkFeeCents != null && (!Number.isSafeInteger(ctx.networkFeeCents) || ctx.networkFeeCents < 0)) return fail("network fee invalid");
  if (ctx.rail != null && (typeof ctx.rail !== "string" || ctx.rail.length > 32)) return fail("rail invalid");
  if (ctx.txidOrSettleIndex != null && (typeof ctx.txidOrSettleIndex !== "string" || ctx.txidOrSettleIndex.length > 256)) return fail("settlement reference invalid");
  return { ok: true };
}

export function ledgerEntryFields(ctx, fees, prevHash, entryHash, createdAt, eventStatus) {
  return {
    escrow_id: ctx.escrow.id,
    load_id: ctx.loadId,
    gross_cents: fees.grossCents,
    express_fee_cents: fees.expressFeeCents,
    carrier_net_cents: fees.carrierNetCents,
    dispatch_invoice_ref: ctx.dispatchInvoiceRef || null,
    network_fee_cents: ctx.networkFeeCents || 0,
    rail: ctx.rail || "btc",
    txid_or_settle_index: ctx.txidOrSettleIndex || null,
    approver: ctx.audit.approver,
    created_at: createdAt,
    event_status: eventStatus,
    prev_hash: prevHash || "",
    entry_hash: entryHash,
  };
}

export async function computeEntryHash(prevHash, fields) {
  // Fixed-field JSON array is unambiguous: a "|" inside a field cannot
  // collide with a field boundary. Refs are length/type bounded upstream.
  const material = JSON.stringify([
    prevHash || "",
    fields.escrow_id, fields.load_id, fields.gross_cents, fields.express_fee_cents,
    fields.carrier_net_cents, fields.dispatch_invoice_ref, fields.network_fee_cents,
    fields.rail, fields.txid_or_settle_index, fields.approver, fields.created_at,
    fields.event_status,
  ]);
  const data = new TextEncoder().encode(material);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}
