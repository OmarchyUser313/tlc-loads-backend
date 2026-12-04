// v5 — POST /api/posts/:id/manage
//
// The poster keeps a one-time token from the create response. Only the SHA-256
// hash of that token is stored (posts.manage_token_hash); the token itself is
// never stored, logged or returned again. No account, no login, no email.
//
// Body: { token, action: "update" | "cover" | "reopen",
//         rate?, pickup_window?, notes?, broker_phone?, broker_email? }
// Returns: { ok: true, id, status, post }
import { json, bad, readJson, clientIp } from "../../../lib/respond.js";
import { getPostRow, mapPost, sha256Hex, ctEqualHex, rateLimit } from "../../../lib/db.js";
import { isEmail, isPhone } from "../../../lib/validate.js";

const ACTIONS = { update: true, cover: true, reopen: true };

export async function onRequestPost({ env, params, request }) {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id < 1) return bad("bad load id", 400);

  const body = await readJson(request);
  if (!body) return bad("expected a JSON body");

  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!token || token.length < 16 || token.length > 128) return bad("management token required", 400);
  const action = String(body.action || "").trim();
  if (!ACTIONS[action]) return bad("action must be update, cover or reopen", 400);

  // Slow down token guessing without ever revealing whether a token exists.
  if (!(await rateLimit(env, clientIp(request), 30, 60, "manage"))) {
    return bad("too many attempts — try again shortly", 429);
  }

  const post = await getPostRow(env, id);
  if (!post) return bad("load not found", 404);
  if (!post.manage_token_hash) return bad("this load has no management token", 403);

  const supplied = await sha256Hex(token);
  if (!ctEqualHex(supplied, String(post.manage_token_hash).toLowerCase())) {
    return bad("invalid management token", 403);
  }

  // Round 3: once escrow exists in a funded/active/settled state, the
  // linehaul rate is frozen for reconciliation. Unfunded load edits still work.
  if (body.rate !== undefined) {
    const escrowRow = await env.DB.prepare("SELECT state FROM escrow WHERE load_id=? AND state IN ('funded','held','disputed','settling','released','paid','expired','cancelled') LIMIT 1").bind(id).first();
    if (escrowRow) return bad("rate cannot be changed while escrow is funded or active", 409);
  }

  try {
    if (action === "cover" || action === "reopen") {
      const status = action === "cover" ? "covered" : "open";
      await env.DB.prepare("UPDATE posts SET status=? WHERE id=?").bind(status, id).run();
      const saved = await getPostRow(env, id);
      return json({ ok: true, id, status: saved.status, post: mapPost(saved) });
    }

    // action === "update" — whitelisted columns only.
    const sets = [];
    const vals = [];
    const errors = [];

    if (body.rate !== undefined) {
      const rate = Number(body.rate);
      if (!Number.isInteger(rate) || rate < 100) errors.push("rate must be a whole number of at least 100");
      else { sets.push("rate=?"); vals.push(rate); }
    }

    if (body.pickup_window !== undefined) {
      const pw = typeof body.pickup_window === "string" ? body.pickup_window.trim() : "";
      if (!pw) errors.push("pickup window cannot be empty");
      else if (pw.length > 160) errors.push("pickup window is too long");
      else { sets.push("pickup_window=?"); vals.push(pw); }
    }

    if (body.notes !== undefined) {
      const notes = typeof body.notes === "string" ? body.notes.trim() : "";
      if (notes.length > 500) errors.push("notes is too long");
      else { sets.push("notes=?"); vals.push(notes || null); }
    }

    if (body.broker_phone !== undefined) {
      const phone = typeof body.broker_phone === "string" ? body.broker_phone.trim() : "";
      if (phone && !isPhone(phone)) errors.push("broker phone does not look like a phone number");
      else { sets.push("broker_phone=?"); vals.push(phone || null); }
    }

    if (body.broker_email !== undefined) {
      const email = typeof body.broker_email === "string" ? body.broker_email.trim() : "";
      if (email && !isEmail(email)) errors.push("broker email does not look like an email address");
      else { sets.push("broker_email=?"); vals.push(email || null); }
    }

    if (errors.length) return bad("check the highlighted fields", 400, errors);
    if (!sets.length) return bad("nothing to update", 400);

    vals.push(id);
    await env.DB.prepare("UPDATE posts SET " + sets.join(", ") + " WHERE id=?").bind(...vals).run();
    const saved = await getPostRow(env, id);
    return json({ ok: true, id, status: saved.status, post: mapPost(saved) });
  } catch (e) {
    return bad("could not update the post: " + e.message, 500);
  }
}
