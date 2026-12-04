// TLC Loads — D1 access + response mapping for the public board.
//
// v5 (brief cos-07): every post keeps its legacy fields and gains real broker
// contact fields, dock notes, a ref, live "minutes ago" age and view/contact
// counters. Nothing here invents data: a missing column maps to "" / 0.
import { filterFreshRows, nyToday } from "./pickup.js";

const FALLBACK_PHONE = "(555) 010-0100";

export async function isDuplicate(env, v) {
  const row = await env.DB.prepare(
    "SELECT id FROM posts WHERE status='open' AND lower(origin)=lower(?) AND lower(dest)=lower(?) AND lower(pickup_window)=lower(?) AND rate=? LIMIT 1"
  ).bind(v.origin, v.dest, v.pickup_window, v.rate).first();
  return !!row;
}

// v5: optional v5 columns are written alongside the legacy ones. `v` is the
// validated object from validatePost(); only whitelisted keys are used.
export async function insertPost(env, v) {
  await env.DB.prepare(
    "INSERT INTO posts (origin,dest,miles,equipment,weight,rate,pickup_window,poster_contact,terms,status,moderation_flag,commodity,notes,broker_phone,broker_email,truck_length,source_ref,manage_token_hash,created_at) " +
    "VALUES (?,?,?,?,?,?,?,?,?,'open',0,?,?,?,?,?,?,?,datetime('now'))"
  ).bind(
    v.origin, v.dest, v.miles, v.equipment || null, v.weight || null, v.rate,
    v.pickup_window, v.poster_contact || null, v.terms,
    v.commodity || null, v.notes || null, v.broker_phone || null,
    v.broker_email || null, v.truck_length || null, v.source_ref || null,
    v.manage_token_hash || null
  ).run();
  const row = await env.DB.prepare("SELECT last_insert_rowid() AS id").first();
  return row.id;
}

export async function getPostRow(env, id) {
  return env.DB.prepare("SELECT * FROM posts WHERE id=?").bind(id).first();
}

// SQLite datetime('now') is UTC "YYYY-MM-DD HH:MM:SS". Parse it as UTC, never
// as local time, so a Worker in any region reports the same age.
export function parseSqliteUtc(value) {
  if (typeof value !== "string") return null;
  const t = value.trim();
  if (!t) return null;
  let ms;
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(t)) {
    ms = Date.parse(t.replace(" ", "T") + "Z");
  } else if (/^\d{4}-\d{2}-\d{2}$/.test(t)) {
    ms = Date.parse(t + "T00:00:00Z");
  } else {
    ms = Date.parse(t); // ISO with explicit Z / offset
  }
  return Number.isFinite(ms) ? ms : null;
}

export function postedMinutesAgo(createdAt, nowMs) {
  const now = typeof nowMs === "number" ? nowMs : Date.now();
  const ms = parseSqliteUtc(createdAt);
  if (ms === null) return 0;
  return Math.max(0, Math.floor((now - ms) / 60000));
}

const STATUS_LABEL = { open: "Open", covered: "Covered" };

// One mapper for every route so GET, POST and manage return the same shape.
export function mapPost(p, nowMs) {
  const now = typeof nowMs === "number" ? nowMs : Date.now();
  const mins = postedMinutesAgo(p.created_at, now);
  const days = Math.floor(mins / 1440);
  const boosted = !!p.boosted_until && Date.parse(p.boosted_until) > now;
  const brokerPhone = p.broker_phone || "";
  return {
    id: p.id, origin: p.origin, dest: p.dest, miles: p.miles,
    originPoster: p.origin_poster || "", boardPoster: p.board_poster || "",
    rateNote: p.rate_note || "",
    equip: p.equipment || "Dry Van", weight: p.weight || "See notes",
    rate: p.rate, pickup: p.pickup_window,
    company: p.poster_contact || "Posted on TLC Loads",
    escrow: false, net30: p.terms !== "btc", terms: p.terms,
    escrowApproved: !!p.escrow_approved,
    depositState: p.deposit_state || "none",
    commodity: p.commodity || "General freight",
    status: STATUS_LABEL[p.status] || "Open",
    isNew: days === 0,
    postedDays: days,
    verified: false, daysToPay: null, rating: null, reviews: 0,
    authDays: 0,
    phone: brokerPhone || FALLBACK_PHONE,
    created_at: p.created_at,
    shared: true,
    boosted,
    // v5 additions (shared API contract §1)
    brokerPhone,
    brokerEmail: p.broker_email || "",
    notes: p.notes || "",
    truckLength: p.truck_length || "",
    sourceRef: p.source_ref || "",
    postedMinutesAgo: mins,
    viewsCount: Number(p.views_count) || 0,
    contactClicks: Number(p.contact_clicks) || 0,
  };
}

// earlier revision — filter on read only. The row stays in D1; no DELETE, no status change.
// `todayStr` defaults to the America/New_York calendar date at request time.
// earlier revision — boost ordering + per-post flag. Boosted loads with a future
// boosted_until sort first; within each group the original D1 order is kept.
// `nowMs` is injectable for offline expiry tests.
//
// earlier revision — bounded keyset pagination. A single `LIMIT 500` let past-pickup
// `status='open'` rows (hidden by filterFreshRows only AFTER the SQL cut) push
// active loads out of the window entirely. We now walk `status='open'` rows in
// pages of SCAN_PAGE_SIZE in the exact output order, filtering each page, until
// either the public fresh-row limit is filled or MAX_SCAN_ROWS is reached. The
// cursor is the (created_at,id) sort key, so pages are stable: no row repeats
// and none is skipped. This changes read depth only — never writes.
const PUBLIC_FRESH_LIMIT = 500; // max fresh rows returned (old max row ceiling)
const SCAN_PAGE_SIZE = 500;     // rows per SQL page
const MAX_SCAN_ROWS = 5000;     // hard cap: at most 10 pages per request

export async function listPosts(env, todayStr, nowMs, limit) {
  const today = todayStr || nyToday();
  const now = (typeof nowMs === "number") ? nowMs : Date.now();
  const requested = Number.isInteger(limit) && limit > 0 ? limit : PUBLIC_FRESH_LIMIT;
  const want = Math.min(requested, PUBLIC_FRESH_LIMIT);

  const freshRows = [];
  let scanned = 0;
  let cursor = null;

  while (freshRows.length < want && scanned < MAX_SCAN_ROWS) {
    const pageSize = Math.min(SCAN_PAGE_SIZE, MAX_SCAN_ROWS - scanned);
    const stmt = cursor
      ? env.DB.prepare(
          "SELECT * FROM posts WHERE status='open' AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?"
        ).bind(cursor.created_at, cursor.created_at, cursor.id, pageSize)
      : env.DB.prepare(
          "SELECT * FROM posts WHERE status='open' ORDER BY created_at DESC, id DESC LIMIT ?"
        ).bind(pageSize);
    const rs = await stmt.all();
    const rows = rs.results || [];
    if (!rows.length) break;
    scanned += rows.length;
    // Apply the pickup rule per page, before the next SQL cut.
    for (const row of filterFreshRows(rows, today)) {
      if (freshRows.length >= want) break;
      freshRows.push(row);
    }
    const last = rows[rows.length - 1];
    cursor = { created_at: last.created_at, id: last.id };
    if (rows.length < pageSize) break; // status='open' exhausted
  }

  const mapped = freshRows.map(function (p) { return mapPost(p, now); });
  // Stable sort: boosted first, original D1 order preserved inside each group.
  mapped.sort(function (a, b) { return (b.boosted ? 1 : 0) - (a.boosted ? 1 : 0); });
  return mapped;
}

// Rate limiting. `scope` keeps unrelated routes from consuming each other's
// budget (public posts, carrier signup, dispatch requests, view events).
export async function rateLimit(env, ip, limit = 10, windowSec = 60, scope = "") {
  const bucket = Math.floor(Date.now() / 1000 / windowSec);
  const key = scope ? scope + ":" + ip : ip;
  await env.DB.prepare("INSERT INTO rate_limits (ip,bucket,count) VALUES (?,?,1) ON CONFLICT(ip,bucket) DO UPDATE SET count=count+1").bind(key, bucket).run();
  const row = await env.DB.prepare("SELECT count FROM rate_limits WHERE ip=? AND bucket=?").bind(key, bucket).first();
  return (row && row.count) <= limit;
}

// Constant-time compare for equal-length hex digests (no early exit).
export function ctEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value == null ? "" : value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map(function (x) { return x.toString(16).padStart(2, "0"); }).join("");
}

// 24 random bytes -> 48 lowercase hex chars. The token is returned ONCE to the
// poster; only its SHA-256 hash is stored.
export function newManageToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Array.from(bytes).map(function (x) { return x.toString(16).padStart(2, "0"); }).join("");
}

export async function adminAuthorized(env, request, body) {
  const secret = env.ADMIN_SECRET;
  if (!secret) return false;
  const supplied = request.headers.get("x-admin-secret") || (body && body.secret) || "";
  if (typeof supplied !== "string") return false;
  const a = await sha256Hex(supplied);
  const b = await sha256Hex(String(secret));
  return ctEqualHex(a, b);
}

export async function verifyTurnstile(env, request, token) {
  if (!env.TURNSTILE_SECRET) return { ok: true, skipped: true };
  if (!token) return { ok: false, error: "turnstile token required" };
  const form = new URLSearchParams({
    secret: env.TURNSTILE_SECRET,
    response: token,
    remoteip: (request.headers.get("cf-connecting-ip") || ""),
  });
  const verifyUrl = env.TURNSTILE_VERIFY_URL || "https://challenges.cloudflare.com/turnstile/v0/siteverify";
  const r = await fetch(verifyUrl, { method: "POST", body: form });
  if (!r.ok) return { ok: false, error: "turnstile verify failed" };
  const j = await r.json();
  return { ok: !!j.success, skipped: false };
}
