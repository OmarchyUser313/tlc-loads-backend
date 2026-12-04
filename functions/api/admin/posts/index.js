// earlier revision — PREVIEW capability build. Guarded admin create route.
// POST /api/admin/posts — same ADMIN_SECRET check as the other admin routes,
// same isDuplicate check as the public route, no Turnstile. Public POST /api/posts
// and the public rate >= 100 rule are untouched.
//
// v5 (brief cos-07): daily pull uploads can now populate the real broker phone,
// broker email, truck length, load reference, commodity and dock notes in the
// same call, so the board shows real contact data instead of a placeholder.
import { json, bad, readJson } from "../../../lib/respond.js";
import { adminAuthorized, isDuplicate, getPostRow, mapPost } from "../../../lib/db.js";

function s(v) { return typeof v === "string" ? v.trim() : ""; }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export async function onRequestPost({ env, request }) {
  const body = await readJson(request);
  if (!body) return bad("expected a JSON body");
  if (!(await adminAuthorized(env, request, body))) return bad("admin secret required", 401);

  const origin = s(body.origin);
  const dest = s(body.dest);
  const pickup_window = s(body.pickup_window || body.pickupWindow);
  const errors = [];
  if (!origin) errors.push("origin is required");
  if (!dest) errors.push("destination is required");
  if (dest.toLowerCase().indexOf("anywhere") > -1) errors.push("“Destination anywhere” posts are not allowed — enter the real delivery city");
  if (!pickup_window) errors.push("pickup window is required");
  if (origin.length > 120) errors.push("origin is too long");
  if (dest.length > 120) errors.push("destination is too long");
  if (pickup_window.length > 160) errors.push("pickup window is too long");

  const equipment = s(body.equipment);
  const weight = s(body.weight);
  const poster_contact = s(body.poster_contact);
  if (equipment.length > 80) errors.push("equipment is too long");
  if (weight.length > 80) errors.push("weight is too long");
  if (poster_contact.length > 160) errors.push("poster_contact is too long");

  // Rate is optional here only. Omitted => store 0 plus a rate note.
  // A supplied rate must still be an integer >= 50 (admin floor, earlier revision).
  // The public POST /api/posts rate >= 100 rule is NOT changed by this file.
  const rateRaw = body.rate;
  const hasRate = !(rateRaw === undefined || rateRaw === null || String(rateRaw).trim() === "");
  let rate = 0;
  if (hasRate) {
    rate = Number(rateRaw);
    if (!Number.isInteger(rate) || rate < 50) errors.push("rate must be at least $50");
  }
  const rate_note = hasRate ? "" : (s(body.rate_note) || "Rate not shown");

  let miles = null;
  const milesRaw = body.miles;
  if (milesRaw !== undefined && milesRaw !== null && String(milesRaw).trim() !== "") {
    miles = Number(milesRaw);
    if (!Number.isInteger(miles) || miles < 1 || miles > 99999) errors.push("miles must be a whole number between 1 and 99999");
  }

  // v5 optional fields — same aliases as the public route.
  const commodity = s(body.commodity);
  const notes = s(body.notes);
  const broker_phone = s(body.broker_phone || body.phone);
  const broker_email = s(body.broker_email || body.email);
  const truck_length = s(body.truck_length || body.length);
  const source_ref = s(body.source_ref);
  if (commodity.length > 80) errors.push("commodity is too long");
  if (notes.length > 500) errors.push("notes is too long");
  if (broker_phone.length > 40) errors.push("broker phone is too long");
  if (broker_email.length > 160 || (broker_email && !EMAIL_RE.test(broker_email))) errors.push("broker email is not valid");
  if (truck_length.length > 40) errors.push("truck length is too long");
  if (source_ref.length > 60) errors.push("source ref is too long");

  if (errors.length) return bad("check the highlighted fields", 400, errors);

  const terms = body.terms === "btc" ? "btc" : "net30";
  const origin_poster = s(body.origin_poster) || null;
  const board_poster = s(body.board_poster) || null;
  const v = { origin, dest, miles, rate, pickup_window, terms };

  if (await isDuplicate(env, v)) return bad("This load is already posted — same pickup, delivery, window and rate", 409);

  try {
    await env.DB.prepare(
      "INSERT INTO posts (origin,dest,miles,equipment,weight,rate,pickup_window,poster_contact,terms,status,moderation_flag,escrow_approved,deposit_state,origin_poster,board_poster,rate_note,commodity,notes,broker_phone,broker_email,truck_length,source_ref,created_at) " +
      "VALUES (?,?,?,?,?,?,?,?,?,'open',0,0,'none',?,?,?,?,?,?,?,?,?,datetime('now'))"
    ).bind(
      v.origin, v.dest, v.miles, equipment || null, weight || null, v.rate,
      v.pickup_window, poster_contact || null, v.terms,
      origin_poster, board_poster, rate_note,
      commodity || null, notes || null, broker_phone || null,
      broker_email || null, truck_length || null, source_ref || null
    ).run();
    const row = await env.DB.prepare("SELECT last_insert_rowid() AS id").first();
    const saved = await getPostRow(env, row.id);
    return json({ ok: true, id: row.id, status: "open", post: mapPost(saved) }, 201);
  } catch (e) {
    return bad("could not save the post: " + e.message, 500);
  }
}

// the reviewer 25 F1 — admin posts is POST-only. GET must be an explicit 405, not
// a fall-through to the SPA 200 text/html response.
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
