// DEMONSTRATION ONLY. Exists so the demo flow can be proven without moving money.
import { json, bad, readJson } from "../../lib/respond.js";
export async function onRequestPost({ env, request }) {
  if ((env.BTC_PROVIDER || "demo") !== "demo") return bad("demo settlement is disabled", 404);
  const b = await readJson(request);
  if (!b || !b.id) return bad("id required");
  const r = await env.DB.prepare("UPDATE btc_payments SET status='paid', settled_at=datetime('now') WHERE id=? AND provider='demo'").bind(b.id).run();
  if (!r.meta || r.meta.changes === 0) return bad("demo invoice not found", 404);
  return json({ ok: true, id: b.id, status: "paid", demo: true });
}
