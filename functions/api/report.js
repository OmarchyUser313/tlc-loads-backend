import { json, bad, readJson, clientIp } from "../lib/respond.js";
import { validateReport } from "../lib/validate.js";
import { rateLimit } from "../lib/db.js";
export async function onRequestPost({ env, request }) {
  const b = await readJson(request);
  if (!b) return bad("expected a JSON body");
  const v = validateReport(b);
  if (!v.ok) return bad("invalid report", 400, v.errors);
  if (!(await rateLimit(env, "report:" + clientIp(request), 20, 60))) return bad("too many reports — slow down", 429);
  const exists = await env.DB.prepare("SELECT id FROM posts WHERE id=?").bind(v.value.loadId).first();
  if (!exists) return bad("load not found", 404);
  await env.DB.prepare("INSERT INTO reports (load_id,reason,reporter_ip,created_at) VALUES (?,?,?,datetime('now'))")
    .bind(v.value.loadId, v.value.reason, clientIp(request)).run();
  return json({ ok: true, queued: true });
}
