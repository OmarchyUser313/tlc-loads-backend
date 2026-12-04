// TLC Ops earlier revision + 38 + 37(observed) — USDC paid activation (PREVIEW).
// Reuses the SAME two paid side-effects as a paid BTCPay invoice:
//   ad order  -> alertAdPaid()      (earlier revision alert outbox)
//   load boost -> applyBoostOnPaid() (earlier revision boosted_until)
// No signing, no settlement, no transfer. A transfer can claim ONE quote only
// (UNIQUE(tx_hash, log_index) on usdc_quotes).
// earlier revision: the paid claim + optional observation insert are one D1 batch, and
// the ad/boost activation is factored into activatePaidQuote() so BOTH a
// successful checkPaid and a signed watcher observation run the same code.
// earlier revision: the paid row records which two sources agreed in usdc_quotes.sources.

import { checkPaid } from "./base.js";
import { alertAdPaid } from "../ads.js";
import { applyBoostOnPaid } from "../boost.js";

// The single paid path. `result` is a paid verdict (from checkPaid, or from a
// signed observation); `opts.observation` optionally adds the observation row
// to the same atomic D1 batch as the quote claim.
export async function activatePaidQuote(env, quote, result, opts = {}) {
  if (!quote) return { activated: false, status: "none", note: "no quote" };
  if (quote.status !== "pending") return { activated: false, status: quote.status, note: "not pending" };
  if (!result || result.status !== "paid")
    return { activated: false, status: (result && result.status) || "none", note: "not paid" };

  const now = new Date().toISOString();
  const claim = env.DB.prepare(
    "UPDATE usdc_quotes SET status='paid', tx_hash=?, log_index=?, paid_at=?, sources=? WHERE id=? AND status='pending'"
  ).bind(result.txHash, result.logIndex, now,
    Array.isArray(result.sources) ? result.sources.join("+") : null, quote.id);

  let upd;
  const obs = opts.observation || null;
  try {
    if (obs) {
      const insert = env.DB.prepare(
        "INSERT INTO usdc_observations (quote_id,amount_units,tx_hash,log_index,block_number,created_at) VALUES (?,?,?,?,?,?)"
      ).bind(String(obs.quoteId), String(obs.amountUnits), obs.txHash,
        Number(obs.logIndex), Number(obs.blockNumber), now);
      // D1 batch is atomic: a duplicate observation rolls the claim back.
      if (typeof env.DB.batch === "function") {
        const res = await env.DB.batch([claim, insert]);
        upd = res[0];
      } else {
        upd = await claim.run();
        await insert.run();
      }
    } else {
      upd = await claim.run();
    }
  } catch (e) {
    const msg = String((e && e.message) || e || "");
    if (obs && /usdc_observations/i.test(msg) && /UNIQUE/i.test(msg))
      return { activated: false, replay: true, status: "paid", note: "observation already recorded" };
    return { activated: false, status: "pending", note: "transfer already claimed by another quote" };
  }
  const changes = upd && upd.meta && typeof upd.meta.changes === "number" ? upd.meta.changes : 1;
  if (!changes) return { activated: false, status: "paid", note: "already claimed" };

  const effects = [];
  if (quote.kind === "ad") {
    const ad = await env.DB.prepare("SELECT * FROM ad_orders WHERE id=?").bind(String(quote.ref_id)).first();
    if (ad) {
      await env.DB.prepare("UPDATE ad_orders SET status='paid', paid_at=? WHERE id=? AND status='pending'")
        .bind(now, quote.ref_id).run();
      await alertAdPaid(env, { ...ad, amount_units: quote.amount_units }); // exact USDC units, no float
      effects.push("ad_orders.paid", "alertAdPaid");
    }
  } else if (quote.kind === "boost") {
    await env.DB.prepare("UPDATE btc_payments SET status='paid', settled_at=?, txid=? WHERE id=? AND status='pending'")
      .bind(now, result.txHash, String(quote.ref_id)).run();
    await applyBoostOnPaid(env, { invoiceId: String(quote.ref_id), status: "paid" }); // same boosted_until path
    effects.push("btc_payments.paid", "applyBoostOnPaid");
  }

  return { activated: true, status: "paid", txHash: result.txHash, logIndex: result.logIndex, effects };
}

export async function settleUsdcQuote(env, quote, deps = {}) {
  if (!quote) return { activated: false, status: "none", note: "no quote" };
  if (quote.status !== "pending") return { activated: false, status: quote.status, note: "not pending" };

  const result = await checkPaid(env, quote, deps);
  if (result.status !== "paid") {
    return {
      activated: false, status: result.status, note: result.note,
      confirmations: result.confirmations, latestBlock: result.latestBlock,
    };
  }
  return activatePaidQuote(env, quote, result, deps);
}
