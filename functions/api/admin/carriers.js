// v5 — GET /api/admin/carriers — requires the ADMIN_SECRET header.
// Read-only list of carrier signups, newest first. No COI, factoring or banking
// data exists in this table by design.
import { json, bad } from "../../lib/respond.js";
import { adminAuthorized } from "../../lib/db.js";

export async function onRequestGet({ env, request }) {
  if (!(await adminAuthorized(env, request, null))) return bad("admin secret required", 401);

  let limit = 200;
  try {
    const u = new URL(request.url);
    const raw = Number(u.searchParams.get("limit"));
    if (Number.isInteger(raw) && raw > 0) limit = Math.min(raw, 500);
  } catch (e) { /* keep the default */ }

  const rs = await env.DB.prepare(
    "SELECT id,company,equipment,lanes,contact,mc_dot,home_base,truck_length,max_weight,status,created_at FROM carriers ORDER BY created_at DESC, id DESC LIMIT ?"
  ).bind(limit).all();
  const carriers = rs.results || [];
  return json({ ok: true, count: carriers.length, carriers });
}

export async function onRequestPost() {
  return bad("use POST /api/carriers", 405);
}
