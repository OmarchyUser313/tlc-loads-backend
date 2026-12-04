// earlier revision — READ-ONLY admin count of past-pickup ("hidden") loads.
// GET /api/admin/hidden-posts  — requires the ADMIN_SECRET header.
// No writes, no deletes, no status changes, no money movement.
import { json, bad } from "../../lib/respond.js";
import { adminAuthorized } from "../../lib/db.js";
import { isPastPickup, nyToday, parsePickup } from "../../lib/pickup.js";

export async function onRequestGet({ env, request }) {
  if (!(await adminAuthorized(env, request, null))) return bad("admin secret required", 401);
  const today = nyToday();
  const rs = await env.DB.prepare(
    "SELECT id,pickup_window,status FROM posts WHERE status='open' ORDER BY id ASC"
  ).all();
  const rows = rs.results || [];
  const hidden = [];
  let unparseable = 0;
  for (const r of rows) {
    const p = parsePickup(r.pickup_window, today);
    if (!p.parseable) { unparseable++; continue; }
    if (isPastPickup(r.pickup_window, today)) hidden.push({ id: r.id, pickup: r.pickup_window, parsed: p.date });
  }
  return json({
    ok: true,
    today_ny: today,
    open_rows_in_d1: rows.length,
    hidden_count: hidden.length,
    unparseable_kept: unparseable,
    hidden,
    note: "Filter-on-read only. Rows remain in D1 with status=open; nothing was deleted or changed.",
  });
}
