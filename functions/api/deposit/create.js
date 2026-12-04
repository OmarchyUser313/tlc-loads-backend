// earlier revision Part C: the poster opens a refundable escrow deposit on their post.
// Preview only. The invoice is created through the SAME pay-panel path
// (functions/lib/btc/index.js -> createInvoice) and linked to the post.
import { json, bad, readJson, clientIp } from "../../lib/respond.js";
import { createInvoice } from "../../lib/btc/index.js";
import { getBtcPrice } from "../../lib/btc/price.js";
import { depositAmount } from "../../lib/deposit.js";
import { rateLimit } from "../../lib/db.js";

export async function onRequestPost({ env, request }) {
  // As with /api/btc/invoice, throttle before any provider/price call.
  if (!(await rateLimit(env, "deposit:" + clientIp(request), 10, 60))) {
    return bad("too many deposit requests from this address — try again shortly", 429);
  }
  const b = await readJson(request);
  if (!b) return bad("expected a JSON body");
  const loadId = Number(b.loadId) || null;
  if (!loadId) return bad("loadId required");

  let post;
  try {
    post = await env.DB.prepare("SELECT id,rate,status,deposit_state FROM posts WHERE id=?").bind(loadId).first();
  } catch (e) { return bad("could not read the load", 500); }
  if (!post || post.status !== "open") return bad("load not found or not open");

  // One active deposit per post. Payment alone never opens escrow.
  if (post.deposit_state === "unpaid" || post.deposit_state === "awaiting_review" || post.deposit_state === "approved") {
    return bad("deposit already open for this post");
  }

  let price;
  try { price = await getBtcPrice(env); }
  catch (e) { return bad("price unavailable: " + e.message, 502); }

  let calc;
  try { calc = depositAmount(post.rate, price); }
  catch (e) { return bad(e.message, 400); }
  const amountSats = calc.amountSats;
  if (amountSats > 100000000) return bad("amount too large");

  // earlier revision — the operator Nov 22 11:20 EST rule (3): deposit and refund are
  // ON-CHAIN, always. Choice: IGNORE any caller-supplied rail override in the
  // body (and ignore BTC_PROVIDER) instead of refusing the request — the deposit
  // is created on the on-chain rail either way. There is no Lightning branch in
  // the deposit path. Refunds are a hand send by the operator; no payment code here.
  const rail = "onchain";
  let inv;
  try {
    inv = await createInvoice(env, {
      amountSats, rail, loadId,
      memo: "TLC Loads escrow deposit — load " + loadId,
    });
  } catch (e) { return bad("invoice provider error: " + e.message, 502); }

  const id = inv.id || (crypto.randomUUID ? crypto.randomUUID() : "dep-" + Date.now());
  try {
    // Same ledger shape and fields as /api/btc/invoice so the existing status
    // poll and webhook detect this payment without any special case.
    await env.DB.prepare(
      "INSERT INTO btc_payments (id,load_id,provider,amount_sats,invoice,hash,address,status,created_at,raw) VALUES (?,?,?,?,?,?,?,'pending',datetime('now'),?)"
    ).bind(id, loadId, inv.provider, amountSats, inv.bolt11 || null, inv.hash || null, inv.address || null,
           JSON.stringify({ deposit: true, demo: !!inv.demo, rail })).run();
    await env.DB.prepare(
      "INSERT INTO deposits (id,load_id,amount_sats,price_usd_per_btc,price_as_of,price_source,invoice_id,payment_hash,state,created_at) VALUES (?,?,?,?,?,?,?,?,'unpaid',datetime('now'))"
    ).bind(id, loadId, amountSats, calc.priceUsdPerBtc, calc.priceAsOf, calc.priceSource, id, inv.hash || null).run();
    await env.DB.prepare("UPDATE posts SET deposit_state='unpaid' WHERE id=?").bind(loadId).run();
  } catch (e) { return bad("ledger write failed: " + e.message, 500); }

  return json({
    ok: true, id, invoiceId: id, loadId,
    provider: inv.provider, rail: inv.rail || rail, demo: !!inv.demo,
    amountSats, state: "unpaid",
    price: { usdPerBtc: calc.priceUsdPerBtc, asOf: calc.priceAsOf, source: calc.priceSource },
    bolt11: inv.bolt11 || null, hash: inv.hash || null,
    address: inv.address || null, uri: inv.uri || null,
    expiresAt: inv.expiresAt,
  }, 201);
}
