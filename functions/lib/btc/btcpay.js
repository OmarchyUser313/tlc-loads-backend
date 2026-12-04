// BTCPay Greenfield: NORMAL invoices + signed webhooks ONLY.
// Verified facts: Greenfield has NO hold-invoice create/settle/cancel
// endpoint. Escrow lives in functions/escrow/lnd.js against LND invoicesrpc.
import { constantTimeEqual } from "./hmac.js";

function base(env) { return String(env.BTCPAY_URL || "").replace(/\/$/, ""); }
function headers(env) {
  return { "content-type": "application/json", "Authorization": "token " + String(env.BTCPAY_API_KEY || "") };
}

export async function createInvoice(env, args, fetchImpl = fetch) {
  if (!env.BTCPAY_URL || !env.BTCPAY_STORE_ID || !env.BTCPAY_API_KEY) throw new Error("BTCPAY_URL / STORE_ID / API_KEY not configured");
  const path = "/api/v1/stores/" + encodeURIComponent(env.BTCPAY_STORE_ID) + "/invoices";
  // earlier revision bug 1: the invoice must collect EXACTLY what the ledger records.
  // Every caller (btc/invoice.js, deposit/create.js) converts to `amountSats`
  // and passes it here. BTCPay supports SATS as an invoice currency unit
  // (docs.btcpayserver.org/FAQ/Stores "How to denominate invoices in sats"),
  // so denominating in SATS removes any USD-rate drift between ledger and
  // checkout. Never fall back to a hardcoded USD amount.
  const sats = Number(args.amountSats);
  if (!Number.isInteger(sats) || sats < 1) throw new Error("btcpay: amountSats must be a positive integer");
  const body = {
    amount: String(sats),
    currency: "SATS",
    metadata: { orderId: String(args.loadId || "TLC Loads") },
  };
  const r = await fetchImpl(base(env) + path, { method: "POST", headers: headers(env), body: JSON.stringify(body) });
  if (!r.ok) throw new Error("BTCPay invoice returned " + r.status);
  const j = await r.json();
  return {
    id: j.id, hash: null, bolt11: null, checkoutLink: j.checkoutLink || null,
    address: j.checkoutLink || null, amountSats: sats,
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
    rawStatus: j.status || "New",
  };
}

// earlier revision — USD-denominated invoice for an ad order. BTCPay's own rate
// provider converts USD -> sats and offers on-chain + Lightning at checkout.
// Additive: the SATS createInvoice above is untouched.
export async function createUsdInvoice(env, args, fetchImpl = fetch) {
  if (!env.BTCPAY_URL || !env.BTCPAY_STORE_ID || !env.BTCPAY_API_KEY) throw new Error("BTCPAY_URL / STORE_ID / API_KEY not configured");
  const amount = Number(args.amountUsd);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("btcpay: amountUsd must be positive");
  const path = "/api/v1/stores/" + encodeURIComponent(env.BTCPAY_STORE_ID) + "/invoices";
  const body = {
    amount: amount.toFixed(2),
    currency: "USD",
    metadata: { orderId: String(args.orderId || "TLC ad") },
  };
  const r = await fetchImpl(base(env) + path, { method: "POST", headers: headers(env), body: JSON.stringify(body) });
  if (!r.ok) throw new Error("BTCPay invoice returned " + r.status);
  const j = await r.json();
  return {
    id: j.id, checkoutLink: j.checkoutLink || null, amountUsd: amount,
    currency: "USD", rawStatus: j.status || "New",
  };
}

export async function getStatus(env, invoiceId, fetchImpl = fetch) {
  if (!invoiceId) return { status: "pending" };
  const path = "/api/v1/stores/" + encodeURIComponent(env.BTCPAY_STORE_ID) + "/invoices/" + encodeURIComponent(invoiceId);
  const r = await fetchImpl(base(env) + path, { headers: headers(env) });
  if (!r.ok) return { status: r.status === 404 ? "expired" : "pending" };
  const j = await r.json();
  const st = String(j.status || "");
  if (st === "InvoiceSettled" || st === "settled" || j.settled === true) return { status: "paid", raw: st };
  if (st === "InvoiceInvalid" || st === "Invalid" || st === "Expired") return { status: "expired", raw: st };
  if (st === "InvoiceProcessing" || st === "Processing") return { status: "pending", seen: true, raw: st };
  return { status: "pending", raw: st || "New" };
}

export async function checkStatus(env, ref, fetchImpl = fetch) {
  return getStatus(env, ref.id || ref.hash, fetchImpl);
}

// Verified recipe: raw bytes -> HMAC-SHA256 -> "sha256=<lowercase hex>" ->
// CONSTANT-TIME compare with BTCPay-Sig, then parse and act.
export async function verifyWebhook(env, request) {
  if (!env.BTCPAY_WEBHOOK_SECRET) return { ok: false, error: "BTCPAY_WEBHOOK_SECRET not configured", poll: true };
  const sig = request.headers.get("BTCPay-Sig") || request.headers.get("btcpay-sig") || "";
  const raw = await request.arrayBuffer();
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(env.BTCPAY_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const digest = await crypto.subtle.sign("HMAC", key, raw);
  const hex = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!constantTimeEqual("sha256=" + hex, sig)) return { ok: false, error: "bad BTCPay-Sig", verified: false };
  let payload;
  try { payload = JSON.parse(new TextDecoder().decode(raw)); }
  catch { return { ok: false, error: "invalid webhook JSON" }; }
  return { ok: true, verified: true, poll: false, payload };
}
