import { json, bad } from "../../lib/respond.js";
import { adminAuthorized } from "../../lib/db.js";
export async function onRequestGet({ env, request }) {
  if (!(await adminAuthorized(env, request, null))) return bad("admin secret required", 401);
  const rs = await env.DB.prepare("SELECT * FROM reports ORDER BY created_at DESC, id DESC LIMIT 200").all();
  return json({ ok: true, reports: rs.results || [] });
}
