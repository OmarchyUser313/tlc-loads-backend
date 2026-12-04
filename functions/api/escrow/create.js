import { json, bad, readJson, clientIp } from "../../lib/respond.js";
import { createHold, isMock } from "../../escrow/lnd.js";
import { encryptPreimage } from "../../lib/crypto.js";
import { rateLimit } from "../../lib/db.js";

export async function onRequestPost({ env, request }) {
  if (env.ESCROW_LIVE !== "true") return bad("Escrow is not live — this board shows a labelled demonstration only", 403);
  // earlier revision: fail closed if the at-rest encryption key is absent — never fall back to plaintext.
  if (!env.ESCROW_PREIMAGE_KEY) return bad("escrow encryption key not configured", 403);
  if (!isMock(env) && (!env.LND_REST_URL || !env.LND_MACAROON)) return bad("escrow credentials not configured", 403);
  // Part C: escrow is only for an OPEN post a named human approved. This gate
  // runs BEFORE the rate limiter and before createHold, so a rejected call spends
  // no limiter slot and never reaches the node.
  const b = await readJson(request);
  if (!b) return bad("expected a JSON body");
  const loadId = Number(b.loadId) || null;
  if (!loadId) return bad("loadId required — escrow is only for an approved open load", 403);
  let post;
  try {
    post = await env.DB.prepare("SELECT id,status,escrow_approved FROM posts WHERE id=?").bind(loadId).first();
  } catch (e) { return bad("could not verify load approval", 403); }
  if (!post || post.status !== "open" || !post.escrow_approved)
    return bad("load is not open and approved for escrow", 403);
  // Each accepted call creates a real hold invoice on the node. Throttle before
  // createHold so a burst cannot reach LND (same limiter as posts/report).
  if (!(await rateLimit(env, "escrow:" + clientIp(request), 5, 60))) return bad("too many hold-invoice requests from this address — try again shortly", 429);
  const amountSats = Number(b.amountSats);
  if (!Number.isInteger(amountSats) || amountSats < 100) return bad("amountSats must be at least 100");
  let hold;
  try {
    hold = await createHold(env, { loadId, amountSats, memo: b.memo || "TLC Loads escrow", cltvExpiry: b.cltvExpiry });
  } catch (e) { return bad("hold invoice failed: " + e.message, 502); }
  const id = hold.id;
  // earlier revision: seal the preimage in the Worker. Only ciphertext is bound to D1;
  // payment_hash stays PLAIN (lookup + cancel need it). Plaintext is never stored.
  let sealedPreimage;
  try { sealedPreimage = await encryptPreimage(hold.preimageHex, env); }
  catch (e) { return bad("escrow preimage encryption failed", 500); }
  try {
    await env.DB.prepare(
      "INSERT INTO escrow (id,load_id,payment_hash,bolt11,amount_sats,state,cltv_expiry,preimage,created_at) VALUES (?,?,?,?,?,'created',?,?,datetime('now'))"
    ).bind(id, loadId, hold.paymentHash, hold.bolt11, amountSats, hold.cltvExpiry, sealedPreimage).run();
    await env.DB.prepare(
      "INSERT INTO btc_payments (id,load_id,provider,amount_sats,hash,invoice,status,created_at,raw) VALUES (?,?,'lnd-hodl',?,?,?,'created',datetime('now'),?)"
    ).bind(id, loadId, amountSats, hold.paymentHash, hold.bolt11, JSON.stringify({ mock: !!hold.mock })).run();
  } catch (e) { return bad("escrow ledger write failed: " + e.message, 500); }
  return json({ ok: true, id, state: "created", paymentHash: hold.paymentHash, bolt11: hold.bolt11, amountSats, cltvExpiry: hold.cltvExpiry, mock: !!hold.mock }, 201);
}
