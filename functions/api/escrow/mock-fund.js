// TEST ONLY. Local mock node funding simulation; refuses when LND_MOCK is off.
import { json, bad } from "../../lib/respond.js";
export async function onRequestPost({ env, request }) {
  if (env.LND_MOCK !== "true") return bad("mock funding is disabled", 404);
  const b = await (request.json().catch(() => ({})));
  if (!b || !b.id) return bad("id required");
  const r = await env.DB.prepare("UPDATE escrow SET state='funded', funded_at=datetime('now') WHERE id=? AND state='created'").bind(b.id).run();
  if (!r.meta || r.meta.changes === 0) return bad("mock escrow not found or not open", 409);
  await env.DB.prepare("UPDATE btc_payments SET status='funded' WHERE id=?").bind(b.id).run();
  return json({ ok: true, id: b.id, state: "funded", mock: true });
}
