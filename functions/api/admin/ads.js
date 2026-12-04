// earlier revision — GET /api/admin/ads (PREVIEW). Admin-secret read of ad orders.
import { json, bad } from "../../lib/respond.js";
import { adminAuthorized } from "../../lib/db.js";

export async function onRequestGet({ env, request }) {
  if (!(await adminAuthorized(env, request, null))) return bad("admin secret required", 401);
  const rs = await env.DB.prepare(
    "SELECT id,placement,company,category,email,amount_usd,invoice_id,status,created_at,paid_at FROM ad_orders ORDER BY id DESC LIMIT 500"
  ).all();
  const orders = rs.results || [];
  return json({ ok: true, count: orders.length, orders });
}
