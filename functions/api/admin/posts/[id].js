import { json, bad, readJson } from "../../../lib/respond.js";
import { adminAuthorized } from "../../../lib/db.js";

export async function onRequestPost({ env, request, params }) {
  const body = (await readJson(request)) || {};
  if (!(await adminAuthorized(env, request, body))) return bad("admin secret required", 401);
  const id = Number(params.id);
  if (!Number.isInteger(id) || id < 1) return bad("invalid load id");
  const action = body.action === "restore" ? "restore"
    : body.action === "approve-escrow" ? "approve-escrow" : "remove";
  if (action === "approve-escrow") {
    const approver = String(body.approver || "").trim();
    if (!approver) return bad("approver name required — a named human must approve escrow");
    const note = String(body.note || "").slice(0, 500);
    try {
      const r = await env.DB.prepare(
        "UPDATE posts SET escrow_approved=1, escrow_approved_by=?, escrow_approved_at=datetime('now') WHERE id=? AND status='open'"
      ).bind(approver, id).run();
      if (!r.meta || r.meta.changes === 0) return bad("open load not found", 404);
      return json({ ok: true, id, escrowApproved: true, approver, note: note || null }, 201);
    } catch (e) { return bad(e.message, 500); }
  }
  const status = action === "remove" ? "removed" : "open";
  try {
    const r = await env.DB.prepare("UPDATE posts SET status=? WHERE id=?").bind(status, id).run();
    if (!r.meta || r.meta.changes === 0) return bad("load not found", 404);
    return json({ ok: true, id, status, action });
  } catch (e) { return bad(e.message, 500); }
}

// the reviewer 25 F1 — this admin load action is POST-only; GET is an explicit 405.
export function onRequestGet() {
  return new Response(JSON.stringify({ error: "Method not allowed" }), {
    status: 405,
    headers: {
      "Content-Type": "application/json",
      "Allow": "POST",
      "Cache-Control": "no-store",
    },
  });
}
