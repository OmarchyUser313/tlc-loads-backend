// TLC Ops earlier revision + 38 — watcher-secret READ of OPEN USDC quotes (PREVIEW).
// The external watcher uses USDC_WATCHER_SECRET here so it never holds the admin
// secret. Returns only the fields needed to match a Transfer log. No address,
// no RPC URL, no config, no secret in the response.
// earlier revision: watcher secret is compared in constant time (hash + timing-safe).
import { json, bad } from "../../lib/respond.js";
import { configured, QUOTE_TTL_MS } from "../../lib/usdc/base.js";
import { safeEqual } from "../../lib/timing.js";

export async function onRequestGet({ env, request }) {
  if (!configured(env)) return bad("USDC on Base is not configured", 503);
  const secret = env && env.USDC_WATCHER_SECRET;
  if (!secret) return bad("watcher not configured", 503);
  if (!(await safeEqual(request.headers.get("x-watcher-secret"), secret)))
    return bad("watcher secret required", 401);

  const all = await env.DB.prepare(
    "SELECT id,kind,ref_id,usd,amount_units,start_block,created_at FROM usdc_quotes WHERE status='pending' ORDER BY id"
  ).all();
  const now = Date.now();
  const open = (all.results || []).filter((r) => {
    const age = Number.isFinite(Date.parse(r.created_at)) ? now - Date.parse(r.created_at) : 0;
    return age <= QUOTE_TTL_MS;
  }).map((r) => ({
    id: r.id, kind: r.kind, refId: r.ref_id, usd: r.usd,
    amountUnits: String(r.amount_units),
    startBlock: Number(r.start_block), createdAt: r.created_at,
  }));
  return json({ ok: true, open });
}
