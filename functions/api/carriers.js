// v5 — POST /api/carriers
//
// A carrier joins the dispatch list: company, equipment, lanes,
// contact, MC/DOT. Deliberately NO COI, NO factoring login, NO banking details —
// those keys are rejected outright and never written to D1.
//
// Returns: 201 { ok: true, id }
import { json, bad, readJson, clientIp } from "../lib/respond.js";
import { validateCarrier } from "../lib/validate.js";
import { rateLimit, verifyTurnstile } from "../lib/db.js";

export async function onRequestPost({ env, request }) {
  const body = await readJson(request);
  if (!body) return bad("expected a JSON body");

  const v = validateCarrier(body);
  if (!v.ok) return bad("check the highlighted fields", 400, v.errors);

  if (!(await rateLimit(env, clientIp(request), 5, 60, "carrier"))) {
    return bad("too many signups from this address — try again shortly", 429);
  }
  const turn = await verifyTurnstile(env, request, body.turnstileToken);
  if (!turn.ok) return bad(turn.error || "human check failed", 400);

  try {
    await env.DB.prepare(
      "INSERT INTO carriers (company,equipment,lanes,contact,mc_dot,home_base,truck_length,max_weight,status,created_at) " +
      "VALUES (?,?,?,?,?,?,?,?,'new',datetime('now'))"
    ).bind(
      v.value.company, v.value.equipment, v.value.lanes || null, v.value.contact,
      v.value.mc_dot, v.value.home_base || null, v.value.truck_length || null,
      v.value.max_weight || null
    ).run();
    const row = await env.DB.prepare("SELECT last_insert_rowid() AS id").first();
    return json({ ok: true, id: row.id }, 201);
  } catch (e) {
    return bad("could not save your details: " + e.message, 500);
  }
}
