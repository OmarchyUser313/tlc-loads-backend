import { json, bad, readJson, clientIp } from "../../lib/respond.js";
import { createInvoice } from "../../lib/btc/index.js";
import { getBtcPrice, usdToSats } from "../../lib/btc/price.js";
import { rateLimit } from "../../lib/db.js";

export async function onRequestPost({ env, request }) {
  // Each accepted call creates an invoice on the provider. Throttle before any
  // provider/price call (same limiter as posts/report).
  if (!(await rateLimit(env, "invoice:" + clientIp(request), 10, 60))) return bad("too many invoice requests from this address — try again shortly", 429);
  const b = await readJson(request);
  if (!b) return bad("expected a JSON body");
  let amountSats = Number(b.amountSats);
  let price = null;
  if (!Number.isInteger(amountSats) || amountSats < 100) {
    if (!b.amountUsd || Number(b.amountUsd) <= 0) return bad("provide amountSats (>=100) or amountUsd");
    try {
      price = await getBtcPrice(env);
      amountSats = usdToSats(b.amountUsd, price.usdPerBtc);
    } catch (e) { return bad("price unavailable: " + e.message, 502); }
  }
  if (amountSats > 100000000) return bad("amount too large");
  const loadId = b.loadId ? Number(b.loadId) : null;
  const rail = b.rail === "onchain" ? "onchain" : "lightning";
  let inv;
  try {
    inv = await createInvoice(env, { amountSats, memo: b.memo || "TLC Loads payment", loadId, rail });
  } catch (e) { return bad("invoice provider error: " + e.message, 502); }
  const id = inv.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()));
  try {
    await env.DB.prepare(
      "INSERT INTO btc_payments (id,load_id,provider,amount_sats,invoice,hash,address,status,created_at,raw) VALUES (?,?,?,?,?,?,?,'pending',datetime('now'),?)"
    ).bind(id, loadId, inv.provider, amountSats, inv.bolt11 || null, inv.hash || null, inv.address || null, JSON.stringify({ demo: !!inv.demo, rail })).run();
  } catch (e) { return bad("ledger write failed: " + e.message, 500); }
  return json({ ok: true, id, provider: inv.provider, rail: inv.rail || rail, demo: !!inv.demo, amountSats, bolt11: inv.bolt11 || null, hash: inv.hash || null, address: inv.address || null, uri: inv.uri || null, expiresAt: inv.expiresAt, price }, 201);
}
