import { json, bad, readJson, clientIp } from "../lib/respond.js";
import { validatePost } from "../lib/validate.js";
import {
  isDuplicate, insertPost, listPosts, rateLimit, verifyTurnstile,
  getPostRow, mapPost, newManageToken, sha256Hex,
} from "../lib/db.js";

export async function onRequestGet({ env }) {
  return json({ ok: true, posts: await listPosts(env) });
}

// v5 — public free post. The poster gets a one-time manage token so they can
// cover, reopen or fix the load later without an account. Only the SHA-256 hash
// of the token is stored; a lost token cannot be recovered, only reissued by an
// admin.
export async function onRequestPost({ env, request }) {
  const body = await readJson(request);
  if (!body) return bad("expected a JSON body");
  const v = validatePost(body);
  if (!v.ok) return bad("check the highlighted fields", 400, v.errors);
  if (!(await rateLimit(env, clientIp(request)))) return bad("too many posts from this address — try again shortly", 429);
  const turn = await verifyTurnstile(env, request, body.turnstileToken);
  if (!turn.ok) return bad(turn.error || "human check failed", 400);
  if (await isDuplicate(env, v.value)) return bad("This load is already posted — same pickup, delivery, window and rate", 409);

  const manageToken = newManageToken();
  const value = { ...v.value, manage_token_hash: await sha256Hex(manageToken) };
  try {
    const id = await insertPost(env, value);
    const row = await getPostRow(env, id);
    return json({
      ok: true,
      id,
      post: mapPost(row),
      manageToken,
      manageUrl: "/#manage=" + id + ":" + manageToken,
    }, 201);
  } catch (e) {
    return bad("could not save the post: " + e.message, 500);
  }
}
