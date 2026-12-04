import { json, bad } from "../lib/respond.js";

// earlier revision — read-only observed-rate summary. No writes, no outbound calls,
// no contact or organization names are read or returned.

export function normalizePlace(value) {
  return String(value == null ? "" : value)
    .toLowerCase().replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ").trim();
}

export function stateOf(value) {
  const s = normalizePlace(value);
  const parts = s.split(",");
  if (parts.length > 1) return parts[parts.length - 1].trim().toUpperCase();
  return /^[a-z]{2}$/.test(s) ? s.toUpperCase() : "";
}

export function dayOf(value) {
  const s = String(value == null ? "" : value);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : "";
}

function weekKey(day) {
  const ms = Date.parse(day + "T00:00:00Z");
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const dayNum = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - dayNum);
  return d.toISOString().slice(0, 10);
}

function median(values) {
  if (!values.length) return null;
  const a = values.slice().sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : Math.round((a[m - 1] + a[m]) / 2 * 100) / 100;
}

// Pure aggregation so the same logic can be exercised with a local fixture.
export function rateSummary(inputRows, equipment) {
  const seen = new Set();
  const rows = [];
  for (const r of inputRows) {
    const rate = Number(r.rate_usd);
    if (!Number.isFinite(rate) || rate <= 0) continue;
    const day = dayOf(r.day);
    const origin = normalizePlace(r.origin);
    const dest = normalizePlace(r.dest);
    const equip = String(r.equipment || "");
    if (equipment && equipment !== "All" && equip !== equipment) continue;
    const k = [day, origin, dest, equip, Math.round(rate)].join("|");
    if (seen.has(k)) continue;
    seen.add(k);
    rows.push({ day, origin, dest, equip, rate: Math.round(rate), miles: Number(r.miles) || 0 });
  }

  const requestedOrigin = normalizePlace(inputRows.requestOrigin || "");
  const requestedDest = normalizePlace(inputRows.requestDest || "");
  const exact = rows.filter(r => r.origin === requestedOrigin && r.dest === requestedDest);
  const useExact = exact.length >= 5;
  const pool = useExact ? exact : rows.filter(r =>
    stateOf(r.origin) === stateOf(requestedOrigin) && stateOf(r.dest) === stateOf(requestedDest)
  );
  const scope = useExact ? "city_lane" : "state_corridor";
  const n = pool.length;
  const rates = pool.map(r => r.rate);
  const rpmRows = pool.filter(r => r.miles > 0).map(r => r.rate / r.miles);
  const weeks = new Set(pool.map(r => weekKey(r.day)).filter(Boolean));
  const distinctWeeks = weeks.size;
  const sufficient = n >= 5;
  const disclaimer = "Observed board rates — estimate only, not a rate guarantee.";
  const trendNote = "Historical trend unlocks after 2+ weeks of observed data on this lane.";

  if (!sufficient) {
    return {
      ok: true, equipment: equipment || "All", scope, n, sufficient: false,
      min: null, median: null, max: null,
      rpm: null, distinctWeeks, trend: null, trendNote, disclaimer,
      message: "Not enough observed rates on this lane yet (n below 5)."
    };
  }

  let trend = null;
  if (distinctWeeks >= 2) {
    const byWeek = {};
    pool.forEach(r => {
      const w = weekKey(r.day);
      if (w) (byWeek[w] = byWeek[w] || []).push(r.rate);
    });
    trend = Object.keys(byWeek).sort().map(w => ({ week: w, medianRate: median(byWeek[w]) }));
  }

  return {
    ok: true, equipment: equipment || "All", scope, n, sufficient: true,
    min: Math.min(...rates), median: median(rates), max: Math.max(...rates),
    rpm: rpmRows.length ? {
      n: rpmRows.length,
      min: Math.min(...rpmRows).toFixed(2),
      median: median(rpmRows.map(v => Math.round(v * 100) / 100)).toFixed(2),
      max: Math.max(...rpmRows).toFixed(2)
    } : null,
    distinctWeeks, trend, trendNote, disclaimer
  };
}

async function rowsFromPosts(env, origin, dest) {
  const stmt = env.DB.prepare(
    "SELECT created_at AS day, origin, dest, equipment, rate, miles FROM posts " +
    "WHERE rate > 0 AND (? = '' OR lower(origin) LIKE '%' || lower(?) || '%') " +
    "AND (? = '' OR lower(dest) LIKE '%' || lower(?) || '%')"
  ).bind(origin || "", origin || "", dest || "", dest || "");
  const res = await stmt.all();
  const rows = (res.results || []).map(p => ({
    day: p.day, origin: p.origin, dest: p.dest, equipment: p.equipment || "Box Truck",
    rate_usd: p.rate, miles: p.miles
  }));
  rows.requestOrigin = origin;
  rows.requestDest = dest;
  return rows;
}

async function appendObservations(env, rows, origin, dest) {
  try {
    const res = await env.DB.prepare(
      "SELECT obs_date AS day, origin_city, origin_state, dest_city, dest_state, equipment, " +
      "rate_usd, miles FROM rate_observations WHERE rate_usd > 0 " +
      "AND (? = '' OR lower(origin_city) LIKE '%' || lower(?) || '%' OR lower(origin_state) = lower(?)) " +
      "AND (? = '' OR lower(dest_city) LIKE '%' || lower(?) || '%' OR lower(dest_state) = lower(?))"
    ).bind(
      origin || "", origin || "", stateOf(origin),
      dest || "", dest || "", stateOf(dest)
    ).all();
    (res.results || []).forEach(o => rows.push({
      day: o.day,
      origin: o.origin_city + ", " + o.origin_state,
      dest: o.dest_city + ", " + o.dest_state,
      equipment: o.equipment,
      rate_usd: o.rate_usd,
      miles: o.miles
    }));
    return true;
  } catch (e) {
    const msg = String((e && e.message) || e || "").toLowerCase();
    if (msg.includes("no such table")) return false;
    throw e;
  }
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const origin = (url.searchParams.get("origin") || "").trim();
  const dest = (url.searchParams.get("dest") || "").trim();
  const equipment = (url.searchParams.get("equipment") || "All").trim();
  if (!origin || !dest) return bad("origin and dest are required", 400);
  if (!["All", "Box Truck", "Power Only"].includes(equipment)) {
    return bad("equipment must be All, Box Truck, or Power Only", 400);
  }
  try {
    const rows = await rowsFromPosts(env, origin, dest);
    const observationsAvailable = await appendObservations(env, rows, origin, dest);
    const summary = rateSummary(rows, equipment);
    summary.origin = origin;
    summary.dest = dest;
    summary.observationsAvailable = observationsAvailable;
    return json(summary);
  } catch (e) {
    // Never leak a raw D1 message, stack trace, or any identifier.
    return json({ ok: false, error: "Rate history is unavailable right now." }, 500);
  }
}
