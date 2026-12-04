// earlier revision: the admin route is now only a way to BLOCK a post.
// A paid deposit opens escrow by itself — there is no admin approval step.
// Blocking = set the post back to NOT approved, by a named human with a reason,
// and mark the deposit refund due. This code NEVER sends a refund or any other
// payment — the operator refunds by hand.
import { json, bad, readJson } from "../../../lib/respond.js";
import { adminAuthorized } from "../../../lib/db.js";
import { postCompletionDepositDisposition } from "../../../lib/deposit.js";

export async function onRequestPost({ env, request, params }) {
  const body = (await readJson(request)) || {};
  if (!(await adminAuthorized(env, request, body))) return bad("admin secret required", 401);

  const id = String(params.id || "");
  if (!id) return bad("invalid deposit id");
  const action = String(body.action || "");
  if (action !== "block") return bad("action must be block — a paid deposit opens escrow on its own");

  const approver = String(body.approver || "").trim();
  if (!approver) return bad("approver name required — a named human must block");
  const reason = String(body.reason || body.note || "").trim();
  if (!reason) return bad("reason required — a named human must record why the post is blocked");

  let d;
  try { d = await env.DB.prepare("SELECT * FROM deposits WHERE id=?").bind(id).first(); }
  catch (e) { return bad("could not read deposit", 500); }
  if (!d) return bad("deposit not found", 404);
  if (!["unpaid", "awaiting_review", "approved", "escrow_opened"].includes(d.state))
    return bad("deposit is not open (already " + d.state + ")");

  // Set the post back to NOT approved, recording the named human and reason.
  const note = "blocked by " + approver + ": " + reason.slice(0, 500);
  try {
    await env.DB.prepare(
      "UPDATE posts SET escrow_approved=0, escrow_approved_by=NULL, escrow_approved_at=NULL, deposit_state='blocked' WHERE id=? AND status='open'"
    ).bind(d.load_id).run();
    // Then mark the deposit refund due — exactly the marking, no payment.
    const disp = await postCompletionDepositDisposition(env, {
      loadId: d.load_id, note, approver,
    });
    if (!disp.marked) return bad("could not mark deposit refund due", 500);
    return json({
      ok: true, id, loadId: d.load_id, state: "refund_due", blocked: true, approver, reason,
      amountSats: disp.amountSats, refundFrom: disp.refundFrom,
      note: "No payment was sent — refund by hand",
    });
  } catch (e) { return bad("block write failed: " + e.message, 500); }
}
