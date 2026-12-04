// Human decision is recorded HERE, before any settle/cancel call can happen.
import { json, bad, readJson } from "../../lib/respond.js";
import { adminAuthorized } from "../../lib/db.js";
export async function onRequestPost({ env, request }) {
  const b = await readJson(request);
  if (!(await adminAuthorized(env, request, b))) return bad("admin secret required", 401);
  if (!b || !b.id) return bad("escrow id required");
  const decision = String(b.decision || "");
  if (!["release", "refund", "dispute"].includes(decision)) return bad("decision must be release, refund or dispute");
  const approver = String(b.approver || "").trim();
  if (!approver) return bad("approver name required — a human must be named");
  const row = await env.DB.prepare("SELECT id,load_id,state FROM escrow WHERE id=?").bind(b.id).first();
  if (!row) return bad("escrow record not found", 404);
  // TERMINAL-STATE GUARD (earlier revision): do not record a new human decision on an
  // escrow that is already final. release.js now refuses such a decision, so a
  // new row here would be inert and misleading; a "dispute" must not be opened
  // on a finished escrow either. Same terminal states + 409, before any INSERT.
  if (["released", "cancelled", "expired"].includes(row.state))
    return bad("escrow is already " + row.state + " — no new audit decision can be recorded", 409);
  await env.DB.prepare("INSERT INTO escrow_releases (escrow_id,load_id,approver,decision,note,created_at) VALUES (?,?,?,?,?,datetime('now'))")
    .bind(b.id, row.load_id || null, approver, decision, String(b.note || "").slice(0, 500)).run();
  if (decision === "dispute") await env.DB.prepare("UPDATE escrow SET state='disputed' WHERE id=?").bind(b.id).run();
  return json({ ok: true, id: b.id, decision, approver, recorded: true }, 201);
}
