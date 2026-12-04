import { verifyHmac } from "./hmac.js";

function base(env) { return String(env.LIGHTNING_REST_URL || "").replace(/\/$/, ""); }
function headers(env) {
  return { "content-type": "application/json", "X-Api-Key": String(env.LIGHTNING_REST_TOKEN || "") };
}

// Blink-style REST Lightning interface: swap the URL/token and the same calls work.
export async function createInvoice(env, args, fetchImpl = fetch) {
  const url = base(env);
  if (!url) throw new Error("LIGHTNING_REST_URL is not configured");
  const r = await fetchImpl(url + "/v1/invoices", {
    method: "POST", headers: headers(env),
    body: JSON.stringify({ amt_msat: args.amountSats * 1000, memo: args.memo || "TLC Loads" }),
  });
  if (!r.ok) throw new Error("invoice provider returned " + r.status);
  const j = await r.json();
  return {
    id: j.payment_hash, hash: j.payment_hash, bolt11: j.payment_request || null,
    address: null, amountSats: args.amountSats,
    expiresAt: j.expires_at ? new Date(j.expires_at * 1000).toISOString() : new Date(Date.now() + 600000).toISOString(),
  };
}

export async function checkStatus(env, ref, fetchImpl = fetch) {
  const url = base(env);
  if (!url || !ref.hash) return { status: "pending" };
  const r = await fetchImpl(url + "/v1/invoices/" + encodeURIComponent(ref.hash), { headers: headers(env) });
  if (!r.ok) return { status: "pending" };
  const j = await r.json();
  if (j.settled || j.paid) return { status: "paid", settled_at: j.settled_at || null };
  if (j.expired) return { status: "expired" };
  return { status: "pending" };
}

export async function verifyWebhook(env, request, fetchImpl = fetch) {
  const raw = await request.text();
  let payload = {};
  try { payload = JSON.parse(raw); } catch { return { ok: false, error: "invalid json" }; }
  if (env.LIGHTNING_REST_WEBHOOK_SECRET) {
    const sig = request.headers.get("x-blink-signature") || request.headers.get("x-webhook-signature") || "";
    if (!(await verifyHmac(env.LIGHTNING_REST_WEBHOOK_SECRET, raw, sig))) return { ok: false, error: "bad signature" };
  }
  return { ok: true, verified: !!env.LIGHTNING_REST_WEBHOOK_SECRET, poll: !env.LIGHTNING_REST_WEBHOOK_SECRET, payload };
}
