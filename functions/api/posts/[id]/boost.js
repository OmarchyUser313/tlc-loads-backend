// earlier revision — POST /api/posts/<id>/boost (PREVIEW). Creates one invoice through
// the existing provider and records it in btc_payments with a boost marker.
// earlier revision — THIRD rail: pay:"usdc" opens a read-only USDC-on-Base quote whose
// price is BOOST_PRICE_USD (code default 3; PREVIEW env is 5 per earlier revision). No money moves.
// BOOST_PRICE_SATS is an env name; when unset the code default is 5000 sats.
// A single BTCPay invoice offers both Lightning and on-chain at checkout;
// this route picks no rail for the payer. No money moves here.
import { json, bad, readJson } from "../../../lib/respond.js";
import { createInvoice } from "../../../lib/btc/index.js";
import { configured, createQuote, formatUnits } from "../../../lib/usdc/base.js";

export const DEFAULT_BOOST_PRICE_SATS = 5000;
export const DEFAULT_BOOST_PRICE_USD = "3"; // test value, NOT an approved price

function token() {
  return (typeof crypto !== "undefined" && crypto.randomUUID)
    ? crypto.randomUUID() : String(Date.now());
}

export async function onRequestPost({ env, params, request }) {
  const b = (await readJson(request)) || {};
  const pay = String(b.pay == null ? "btc" : b.pay) === "usdc" ? "usdc" : "btc";
  if (pay === "usdc" && !configured(env)) return bad("USDC on Base is not configured", 503);

  const loadId = Number(params.id);
  if (!Number.isInteger(loadId) || loadId <= 0) return bad("bad load id", 400);
  const post = await env.DB.prepare("SELECT id FROM posts WHERE id=? AND status='open'").bind(loadId).first();
  if (!post) return bad("load not found", 404);

  let inv = null, quote = null, id;
  if (pay === "btc") {
    let sats = Number(env.BOOST_PRICE_SATS);
    if (!Number.isInteger(sats) || sats < 1) sats = DEFAULT_BOOST_PRICE_SATS; // code default
    try {
      inv = await createInvoice(env, {
        amountSats: sats, memo: "TLC Load boost (test price)", loadId, rail: "lightning",
      });
    } catch (e) {
      return bad("invoice provider error: " + e.message, 502);
    }
    id = inv.id || token();
  } else {
    const usd = (env.BOOST_PRICE_USD && String(env.BOOST_PRICE_USD).trim()) || DEFAULT_BOOST_PRICE_USD;
    id = "usdc-" + token();
    try {
      // earlier revision fix 1: bounded tail regeneration when a pending amount collides.
      quote = await createQuote(env, usd, {}, async (q) =>
        env.DB.prepare(
          "INSERT INTO usdc_quotes (kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES ('boost',?,?,?,?,'pending',?)"
        ).bind(id, q.usd, q.amountUnits, q.startBlock, new Date().toISOString()).run()
      );
    } catch (e) {
      return bad("USDC quote write failed: " + e.message, 502);
    }
  }

  try {
    if (pay === "btc") {
      await env.DB.prepare(
        "INSERT INTO btc_payments (id,load_id,provider,amount_sats,invoice,hash,address,status,created_at,raw,kind) VALUES (?,?,?,?,?,?,?,'pending',datetime('now'),?,?)"
      ).bind(id, loadId, inv.provider, inv.amountSats, inv.bolt11 || null, inv.hash || null, inv.address || null,
        JSON.stringify({ demo: !!inv.demo, rail: inv.rail || "lightning", boost: true }), "boost").run();
    } else {
      // A boost ledger row is kept so the PAID path reuses applyBoostOnPaid() byte-for-byte.
      await env.DB.prepare(
        "INSERT INTO btc_payments (id,load_id,provider,amount_sats,invoice,hash,address,status,created_at,raw,kind) VALUES (?,?,'usdc',0,NULL,NULL,NULL,'pending',datetime('now'),?, 'boost')"
      ).bind(id, loadId, JSON.stringify({ usdc: true, boost: true, amount_units: quote.amountUnits, start_block: quote.startBlock })).run();
    }
  } catch (e) {
    return bad("ledger write failed: " + e.message, 500);
  }

  let quoteId = null;
  if (pay === "usdc") {
    // Insert already happened inside createQuote() (fix-1 retry loop).
    const qr = await env.DB.prepare("SELECT id FROM usdc_quotes WHERE kind='boost' AND ref_id=? AND amount_units=? ORDER BY id DESC LIMIT 1")
      .bind(id, quote.amountUnits).first();
    quoteId = qr ? qr.id : null;
  }

  if (pay === "btc") {
    return json({
      ok: true, id, loadId, amountSats: inv.amountSats, provider: inv.provider,
      checkoutLink: inv.checkoutLink || null, bolt11: inv.bolt11 || null,
      status: "pending", testPrice: !env.BOOST_PRICE_SATS,
    }, 201);
  }
  return json({
    ok: true, id, loadId, pay: "usdc", quoteId,
    amountUsdc: formatUnits(quote.amountUnits), amountUnits: quote.amountUnits,
    usdcAddress: String(env.USDC_BASE_ADDRESS).trim(), startBlock: quote.startBlock,
    status: "pending", testPrice: !env.BOOST_PRICE_USD,
  }, 201);
}
