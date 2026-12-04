// v5 — GET /api/admin/dispatch-requests — requires the ADMIN_SECRET header.
// Read-only list of one-tap dispatch requests, newest first, joined to the load
// lane so the reviewer can triage without a second lookup.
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
    "SELECT d.id, d.load_id, d.carrier_name, d.contact, d.mc_dot, d.equipment, d.notes, d.status, d.created_at, " +
    "p.origin AS load_origin, p.dest AS load_dest, p.status AS load_status " +
    "FROM dispatch_requests d LEFT JOIN posts p ON p.id = d.load_id " +
    "ORDER BY d.created_at DESC, d.id DESC LIMIT ?"
  ).bind(limit).all();
  const dispatchRequests = rs.results || [];
  return json({ ok: true, count: dispatchRequests.length, dispatchRequests });
}

export async function onRequestPost() {
  return bad("use POST /api/dispatch-requests", 405);
}
