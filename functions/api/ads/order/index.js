// earlier revision — POST /api/ads/order (PREVIEW). One BTCPay USD invoice for month 1.
// earlier revision — THIRD rail: pay:"usdc" opens a read-only USDC-on-Base quote.
// Server-side price only; the browser cannot supply an amount. No money moves.
import { json, bad, readJson, clientIp } from "../../../lib/respond.js";
import { rateLimit, verifyTurnstile } from "../../../lib/db.js";
import { createUsdInvoice } from "../../../lib/btc/btcpay.js";
import { priceFor } from "../../../lib/ads.js";
import { configured, createQuote, formatUnits } from "../../../lib/usdc/base.js";

function token() {
  return (typeof crypto !== "undefined" && crypto.randomUUID)
    ? crypto.randomUUID() : String(Date.now());
}

export async function onRequestPost({ env, request }) {
  // Throttle before any provider call (same limiter family as /api/btc/invoice).
  if (!(await rateLimit(env, "adorder:" + clientIp(request), 10, 60)))
    return bad("too many ad order requests from this address — try again shortly", 429);
  const b = await readJson(request);
  if (!b) return bad("expected a JSON body");

  const pay = String(b.pay == null ? "btc" : b.pay) === "usdc" ? "usdc" : "btc";
  if (pay === "usdc" && !configured(env)) return bad("USDC on Base is not configured", 503);

  // PRICE IS SERVER-SIDE. Any amount in the body is ignored completely.
  const price = priceFor(b.placement);
  if (price == null) return bad("pick a placement", 400);

  const company = String(b.company == null ? "" : b.company).trim();
  const category = String(b.category == null ? "" : b.category).trim();
  const email = String(b.email == null ? "" : b.email).trim();
  if (!company || !category || !email) return bad("fill company, category and email", 400);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad("email looks wrong", 400);

  const turn = await verifyTurnstile(env, request, b.turnstileToken);
  if (!turn.ok) return bad(turn.error || "human check failed", 400);

  let inv = null, quote = null, invoiceId;
  try {
    if (pay === "btc") {
      inv = await createUsdInvoice(env, { amountUsd: price, orderId: "TLC ad " + b.placement });
      invoiceId = inv.id;
    } else {
      invoiceId = "usdc:" + token();
    }
  } catch (e) {
    return bad("invoice provider error: " + e.message, 502);
  }

  let id = null;
  try {
    const r = await env.DB.prepare(
      "INSERT INTO ad_orders (placement,company,category,email,amount_usd,invoice_id,status,created_at) VALUES (?,?,?,?,?,?,'pending',datetime('now'))"
    ).bind(String(b.placement).toLowerCase(), company, category, email, price, invoiceId).run();
    id = r.meta && r.meta.last_row_id ? r.meta.last_row_id : null;
  } catch (e) {
    return bad("order write failed: " + e.message, 500);
  }

  let quoteId = null;
  if (pay === "usdc") {
    try {
      // earlier revision fix 1: the partial UNIQUE(amount_units) WHERE pending index makes
      // a collision surface here; createQuote regenerates the 1..9999 tail (bounded).
      quote = await createQuote(env, price, {}, async (q) =>
        env.DB.prepare(
          "INSERT INTO usdc_quotes (kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES ('ad',?,?,?,?,'pending',?)"
        ).bind(String(id), q.usd, q.amountUnits, q.startBlock, new Date().toISOString()).run()
      );
      const qr = await env.DB.prepare(
        "SELECT id FROM usdc_quotes WHERE kind='ad' AND ref_id=? AND amount_units=? ORDER BY id DESC LIMIT 1"
      ).bind(String(id), quote.amountUnits).first();
      quoteId = qr ? qr.id : null;
    } catch (e) {
      return bad("quote write failed: " + e.message, 500);
    }
  }

  const out = {
    ok: true, id, placement: String(b.placement).toLowerCase(),
    amountUsd: price, status: "pending", pay,
  };
  if (pay === "btc") {
    out.invoiceId = inv.id;
    out.checkoutLink = inv.checkoutLink;
  } else {
    out.quoteId = quoteId;
    out.amountUnits = quote.amountUnits;            // exact integer, decimal string
    out.amountUsdc = formatUnits(quote.amountUnits); // display only
    out.usdcAddress = String(env.USDC_BASE_ADDRESS).trim();
    out.startBlock = quote.startBlock;
  }
  return json(out, 201);
}
