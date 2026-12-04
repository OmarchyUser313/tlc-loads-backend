// LND invoicesrpc REST for HODL escrow. Facts are verified, not assumed.
// BTCPay Greenfield cannot do this: no hold/settle/cancel endpoint exists.
// Only the restricted invoicesrpc macaroon is used here; never admin.macaroon.
export function isMock(env) { return env.LND_MOCK === "true"; }

function bytesToB64(bytes) {
  return btoa(Array.from(new Uint8Array(bytes)).map((b) => String.fromCharCode(b)).join(""));
}
function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
function headers(env) {
  return { "content-type": "application/json", "Grpc-Metadata-Macaroon": String(env.LND_MACAROON || "") };
}
function root(env) { return String(env.LND_REST_URL || "").replace(/\/$/, ""); }

export function derive(preimageHex) {
  const preimage = hexToBytes(preimageHex);
  return crypto.subtle.digest("SHA-256", preimage).then((d) => ({
    hashB64: bytesToB64(d),
    preimageB64: bytesToB64(preimage),
  }));
}

// POST /v2/invoices/hodl — hash is SUPPLIED by the app (SHA256 of preimage).
export async function createHold(env, args, fetchImpl = fetch) {
  const preimageHex = args.preimageHex || Array.from(crypto.getRandomValues(new Uint8Array(32))).map((b) => b.toString(16).padStart(2, "0")).join("");
  const { hashB64 } = await derive(preimageHex);
  const cltv = Number(args.cltvExpiry || env.LND_CLTV_EXPIRY || 0) || null;
  if (isMock(env)) {
    return {
      id: "mock-" + hashB64.slice(0, 12).replace(/\+/g, "-").replace(/\//g, "_"), paymentHash: hashB64,
      bolt11: "lnbc-MOCK-HODL-" + hashB64.slice(0, 12), preimageHex,
      cltvExpiry: cltv, mock: true,
    };
  }
  if (!env.LND_REST_URL || !env.LND_MACAROON) throw new Error("LND_REST_URL / LND_MACAROON not configured");
  const body = { memo: args.memo || "TLC Loads escrow", hash: hashB64, value: args.amountSats, cltv_expiry: cltv };
  if (args.expiry) body.expiry = args.expiry;
  const r = await fetchImpl(root(env) + "/v2/invoices/hodl", { method: "POST", headers: headers(env), body: JSON.stringify(body) });
  if (!r.ok) throw new Error("LND AddHoldInvoice returned " + r.status);
  const j = await r.json();
  return {
    id: j.add_index ? String(j.add_index) : hashB64.slice(0, 12),
    paymentHash: hashB64, bolt11: j.payment_request || null,
    preimageHex, cltvExpiry: cltv, mock: false,
  };
}

// GET /v2/invoices/lookup?payment_hash=<base64>. Only SETTLED with
// settle_index is final; ACCEPTED means funds held, not received.
export async function lookup(env, ref, fetchImpl = fetch) {
  if (isMock(env)) {
    const row = ref.state ? ref : (env.DB ? await env.DB.prepare("SELECT state FROM escrow WHERE id=?").bind(ref.id).first() : null);
    const st = (row && row.state) || "created";
    const map = { created: "OPEN", funded: "ACCEPTED", held: "ACCEPTED", released: "SETTLED", cancelled: "CANCELED", disputed: "ACCEPTED", expired: "CANCELED" };
    return { lndState: map[st] || "OPEN", status: st, mock: true };
  }
  if (!env.LND_REST_URL || !env.LND_MACAROON) throw new Error("LND_REST_URL / LND_MACAROON not configured");
  const url = root(env) + "/v2/invoices/lookup?payment_hash=" + encodeURIComponent(ref.paymentHash);
  const r = await fetchImpl(url, { headers: headers(env) });
  if (!r.ok) return { lndState: "UNKNOWN", status: "unknown", error: "lookup returned " + r.status };
  const j = await r.json();
  let status = "created";
  if (j.state === "ACCEPTED") status = "funded";
  if (j.state === "SETTLED") status = "released";
  if (j.state === "CANCELED") status = "cancelled";
  return { lndState: j.state || "OPEN", settleIndex: j.settle_index || null, amountSats: Number(j.value || j.amt_paid_sat || 0), status, mock: false };
}

// POST /v2/invoices/settle — IRREVOCABLE release. Gate is in the API layer.
export async function settle(env, ref, fetchImpl = fetch) {
  if (isMock(env)) return { ok: true, lndState: "SETTLED", mock: true };
  if (!env.LND_REST_URL || !env.LND_MACAROON) throw new Error("LND_REST_URL / LND_MACAROON not configured");
  const { preimageB64 } = await derive(ref.preimageHex);
  const r = await fetchImpl(root(env) + "/v2/invoices/settle", {
    method: "POST", headers: headers(env), body: JSON.stringify({ preimage: preimageB64 }),
  });
  if (!r.ok) throw new Error("LND SettleInvoice returned " + r.status);
  return { ok: true, lndState: "SETTLED", mock: false };
}

// POST /v2/invoices/cancel — refund to sender. Gate is in the API layer.
export async function cancel(env, ref, fetchImpl = fetch) {
  if (isMock(env)) return { ok: true, lndState: "CANCELED", mock: true };
  if (!env.LND_REST_URL || !env.LND_MACAROON) throw new Error("LND_REST_URL / LND_MACAROON not configured");
  const r = await fetchImpl(root(env) + "/v2/invoices/cancel", {
    method: "POST", headers: headers(env), body: JSON.stringify({ payment_hash: ref.paymentHash }),
  });
  if (!r.ok) throw new Error("LND CancelInvoice returned " + r.status);
  return { ok: true, lndState: "CANCELED", mock: false };
}
