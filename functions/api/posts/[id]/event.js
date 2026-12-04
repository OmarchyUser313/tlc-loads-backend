// v5 — POST /api/posts/:id/event
//
// Records an anonymous board event: a load was viewed, or a carrier pressed
// "contact". Counters only — no IP, no user id, no PII is stored against the
// load, and nothing about the reader is returned.
//
// Body: { type: "view" | "contact" }
// Returns: { ok: true, viewsCount, contactClicks }
import { json, bad, readJson, clientIp } from "../../../lib/respond.js";
import { rateLimit } from "../../../lib/db.js";

export async function onRequestPost({ env, params, request }) {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id < 1) return bad("bad load id", 400);

  const body = await readJson(request);
  if (!body) return bad("expected a JSON body");
  const type = String(body.type || "").trim();
  if (type !== "view" && type !== "contact") return bad("type must be view or contact", 400);

  // Per-IP budget, separate from every other route. Views are cheap and can be
  // frequent on a busy board; contact clicks are rarer.
  if (!(await rateLimit(env, clientIp(request), type === "view" ? 240 : 60, 60, "evt"))) {
    return bad("too many events — try again shortly", 429);
  }

  // Column name is a literal chosen by the branch, never caller input.
  const sql = type === "view"
    ? "UPDATE posts SET views_count = views_count + 1 WHERE id=?"
    : "UPDATE posts SET contact_clicks = contact_clicks + 1 WHERE id=?";

  try {
    const res = await env.DB.prepare(sql).bind(id).run();
    const changes = res && res.meta ? Number(res.meta.changes) : 1;
    const row = await env.DB.prepare("SELECT views_count, contact_clicks FROM posts WHERE id=?").bind(id).first();
    if (!row || changes === 0) return bad("load not found", 404);
    return json({
      ok: true,
      viewsCount: Number(row.views_count) || 0,
      contactClicks: Number(row.contact_clicks) || 0,
    });
  } catch (e) {
    return bad("could not record the event", 500);
  }
}
