// v5 — POST /api/dispatch-requests
//
// "Dispatch this load" in one tap: a carrier asks the operator to dispatch a
// specific load; the operator sets any dispatch fee. This is a request, not a
// booking — nothing is promised and no rate is guaranteed by the response.
//
// Returns: 201 { ok: true, id }
import { json, bad, readJson, clientIp } from "../lib/respond.js";
import { validateDispatchRequest } from "../lib/validate.js";
import { rateLimit, verifyTurnstile, getPostRow } from "../lib/db.js";

export async function onRequestPost({ env, request }) {
  const body = await readJson(request);
  if (!body) return bad("expected a JSON body");

  const v = validateDispatchRequest(body);
  if (!v.ok) return bad("check the highlighted fields", 400, v.errors);

  if (!(await rateLimit(env, clientIp(request), 8, 60, "dispatch"))) {
    return bad("too many requests from this address — try again shortly", 429);
  }
  const turn = await verifyTurnstile(env, request, body.turnstileToken);
  if (!turn.ok) return bad(turn.error || "human check failed", 400);

  const load = await getPostRow(env, v.value.load_id);
  if (!load) return bad("load not found", 404);

  try {
    await env.DB.prepare(
      "INSERT INTO dispatch_requests (load_id,carrier_name,contact,mc_dot,equipment,notes,status,created_at) " +
      "VALUES (?,?,?,?,?,?,'new',datetime('now'))"
    ).bind(
      v.value.load_id, v.value.carrier_name, v.value.contact,
      v.value.mc_dot || null, v.value.equipment || null, v.value.notes || null
    ).run();
    const row = await env.DB.prepare("SELECT last_insert_rowid() AS id").first();
    return json({ ok: true, id: row.id }, 201);
  } catch (e) {
    return bad("could not save the request: " + e.message, 500);
  }
}
