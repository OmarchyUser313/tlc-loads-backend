function base(env) { return String(env.LNBITS_URL || "").replace(/\/$/, ""); }
function headers(env) {
  return { "content-type": "application/json", "X-Api-Key": String(env.INVOICE_KEY || "") };
}

export async function createInvoice(env, args, fetchImpl = fetch) {
  const url = base(env);
  if (!url || !env.INVOICE_KEY) throw new Error("LNBITS_URL / INVOICE_KEY are not configured");
  const r = await fetchImpl(url + "/api/v1/payments", {
    method: "POST", headers: headers(env),
    body: JSON.stringify({ out: false, amount: args.amountSats, memo: args.memo || "TLC Loads" }),
  });
  if (!r.ok) throw new Error("lnbits invoice returned " + r.status);
  const j = await r.json();
  return {
    id: j.payment_hash, hash: j.payment_hash, bolt11: j.payment_request || null,
    address: null, amountSats: args.amountSats,
    expiresAt: j.expiry ? new Date(j.expiry * 1000).toISOString() : new Date(Date.now() + 600000).toISOString(),
  };
}

export async function checkStatus(env, ref, fetchImpl = fetch) {
  const url = base(env);
  if (!url || !ref.hash) return { status: "pending" };
  const r = await fetchImpl(url + "/api/v1/payments/" + encodeURIComponent(ref.hash), { headers: headers(env) });
  if (r.status === 404) return { status: "expired" };
  if (!r.ok) return { status: "pending" };
  const j = await r.json();
  if (j.paid) return { status: "paid", settled_at: j.timestamp ? new Date(j.timestamp * 1000).toISOString() : null };
  return { status: "pending" };
}
