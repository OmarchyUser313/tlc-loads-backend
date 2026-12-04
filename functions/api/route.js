// GET /api/route?origin=<City, ST>&dest=<City, ST>&equipment=Box Truck|Power Only
//
// Cache-first truck routing for the board. Order of operations:
//   1. validate input (clean 400 JSON, no stack trace)
//   2. rate limit 30 req / 60 s per IP, scope "route" (429). Fails CLOSED (503)
//      when the limiter store is unavailable: a degraded D1 must never make this
//      route an unmetered path into the Valhalla container.
//   3. D1 route_cache lookup, keyed by lane + extract date + profile version
//      (honours the 30-day window, tolerates a missing table)
//   4. upstream Valhalla /route with a 4 s AbortController timeout and optional
//      X-Valhalla-Token header
//   5. fail-open: HTTP 200 `fallback_estimate` on missing/unreachable/timed-out/
//      erroring upstream. No raw D1 message, URL, host or upstream error is ever
//      returned to the client.
//
// Toll data is a flag + distance only. This file contains no dollar toll figure.

import { json, bad, clientIp } from "../lib/respond.js";
import { rateLimit } from "../lib/db.js";
import { coords, resolvePlace, stateOf } from "../lib/routing/city-index.js";
import {
  EQUIPMENT,
  DISCLAIMER,
  ATTRIBUTION,
  buildRouteRequest,
  truckProfile,
  summarizeTrip,
  fallbackEstimate,
} from "../lib/routing/valhalla.js";

const TIMEOUT_MS = 4000;
const CACHE_DAYS = 30;
// Cap on the serialized ?json= query used for the GET retry. Above this we do
// not build the URL at all: we fail open with a static reason instead of
// sending an oversized request line to the router.
export const GET_RETRY_MAX_BYTES = 8192;
// Bumped whenever buildRouteRequest / truckProfile change shape. It is part of
// the cache key, so a profile change cannot serve routes computed for the old
// profile.
export const ROUTING_PROFILE_VERSION = "truck-prof-1";

// "Detroit, MI" / "Miami, FL" / "St. Louis, MO". Rejects free text, digits-only,
// and anything without a 2-letter state so we never geocode a guess.
export function placeValid(value) {
  const s = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z][A-Za-z .'-]{1,39},\s*[A-Za-z]{2}$/.test(s) && !!stateOf(s);
}

// Cache provenance: the OSM extract date plus the routing profile version.
// A rebuilt extract (or a new profile) produces a different key, so the 30-day
// window can never serve a route computed from stale tiles. An unset extract
// date is its own bucket ("unversioned") and is never mixed with a dated one.
export function cacheVersion(env) {
  const extract = env && env.OSM_EXTRACT_DATE ? String(env.OSM_EXTRACT_DATE).trim() : "unversioned";
  const profile = env && env.ROUTING_PROFILE_VERSION
    ? String(env.ROUTING_PROFILE_VERSION).trim()
    : ROUTING_PROFILE_VERSION;
  return extract + "|" + profile;
}

export function cacheKey(origin, dest, equipment, env) {
  const norm = (s) => String(s == null ? "" : s).toLowerCase().replace(/\s+/g, " ").replace(/\s*,\s*/g, ", ").trim();
  return [norm(origin), norm(dest), String(equipment || "").toLowerCase().trim(), cacheVersion(env)].join("|");
}

// Loopback is the only place plain http is allowed: a local Valhalla proxy on
// 127.0.0.1/localhost/[::1] is a same-machine transport. Any remote token sent
// over cleartext http is refused before callUpstream can attach the header.
function loopbackHost(hostname) {
  const h = String(hostname || "").toLowerCase();
  return h === "localhost" || h === "127.0.0.1" || h === "[::1]";
}

// Accepts a full /route URL or a bare base URL; strips any query/hash and makes
// sure the path ends in /route. Non-http(s) values and remote http values are
// refused (SSRF + cleartext-token guard).
export function routeEndpoint(value) {
  const base = String(value == null ? "" : value).trim();
  if (!base) return "";
  let url;
  try {
    url = new URL(base);
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  if (url.protocol === "http:" && !loopbackHost(url.hostname)) return "";
  let p = url.pathname.replace(/\/+$/, "");
  if (!/\/route$/.test(p)) p = p + "/route";
  url.pathname = p;
  url.search = "";
  url.hash = "";
  return url.toString();
}

function missingTable(err) {
  const msg = String((err && err.message) || err || "").toLowerCase();
  return msg.includes("no such table");
}

async function readCache(env, key) {
  try {
    const row = await env.DB.prepare(
      "SELECT payload FROM route_cache WHERE cache_key=? AND updated_at >= datetime('now','-" + CACHE_DAYS + " days')"
    ).bind(key).first();
    if (!row || !row.payload) return null;
    const parsed = JSON.parse(row.payload);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (err) {
    // Missing table on a fresh DB: behave exactly like the no-cache path.
    if (missingTable(err)) return null;
    return null;
  }
}

async function writeCache(env, key, body) {
  try {
    await env.DB.prepare(
      "INSERT INTO route_cache (cache_key,origin,dest,equipment,mode,miles,drive_minutes,has_tolls,toll_miles,polyline6,payload,osm_extract_date,updated_at) " +
      "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,datetime('now')) " +
      "ON CONFLICT(cache_key) DO UPDATE SET mode=excluded.mode, miles=excluded.miles, " +
      "drive_minutes=excluded.drive_minutes, has_tolls=excluded.has_tolls, toll_miles=excluded.toll_miles, " +
      "polyline6=excluded.polyline6, payload=excluded.payload, osm_extract_date=excluded.osm_extract_date, " +
      "updated_at=datetime('now')"
    ).bind(
      key,
      body.origin,
      body.dest,
      body.equipment,
      body.mode || "valhalla",
      body.miles,
      body.driveMinutes,
      body.hasTolls ? 1 : 0,
      body.tollMiles,
      body.polyline6,
      JSON.stringify(body),
      body.osmExtractDate
    ).run();
    return true;
  } catch (err) {
    if (missingTable(err)) return false;
    return false;
  }
}

// Builds the ?json= query for the GET retry, or "" when the serialized query
// would exceed GET_RETRY_MAX_BYTES. Exported so the offline suite can exercise
// the boundary without an 8 KB request.
export function getRetryQuery(body) {
  const query = new URLSearchParams({ json: JSON.stringify(body) }).toString();
  const bytes = new TextEncoder().encode(query).length;
  return bytes > GET_RETRY_MAX_BYTES ? "" : query;
}

export async function callUpstream(endpoint, body, token) {
  const headers = { "content-type": "application/json" };
  if (token) headers["X-Valhalla-Token"] = token;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    let res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    // Some Valhalla deployments only expose the GET ?json= form. Never retry
    // with a query longer than the cap: fail open with a static reason instead.
    if (res.status === 405 || res.status === 501) {
      const query = getRetryQuery(body);
      if (!query) {
        const err = new Error("get_retry_payload_too_long");
        err.code = "get_retry_payload_too_long";
        throw err;
      }
      res = await fetch(endpoint + (endpoint.includes("?") ? "&" : "?") + query, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

function basePayload(env, origin, dest, equipment) {
  const originPlace = resolvePlace(origin);
  const destPlace = resolvePlace(dest);
  return {
    ok: true,
    mode: "fallback_estimate",
    origin,
    dest,
    equipment,
    originApprox: !!(originPlace && originPlace.approx),
    destApprox: !!(destPlace && destPlace.approx),
    centroidFallback: !!(originPlace && originPlace.approx) || !!(destPlace && destPlace.approx),
    truckProfile: truckProfile(equipment),
    miles: null,
    driveMinutes: null,
    hasTolls: false,
    tollMiles: 0,
    polyline6: null,
    pointsXY: [],
    warnings: [],
    osmExtractDate: env && env.OSM_EXTRACT_DATE ? String(env.OSM_EXTRACT_DATE) : null,
    disclaimer: DISCLAIMER,
    attribution: ATTRIBUTION,
  };
}

function fallbackResponse(env, origin, dest, equipment, reason) {
  const payload = basePayload(env, origin, dest, equipment);
  const originLL = coords(origin);
  const destLL = coords(dest);
  const est = fallbackEstimate(originLL, destLL);
  payload.miles = est.miles;
  payload.driveMinutes = est.driveMinutes;
  payload.pointsXY = est.pointsXY;
  payload.warnings = [reason];
  if (est.miles == null) payload.warnings.push("coordinates_unavailable");
  return json(payload, 200);
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const origin = (url.searchParams.get("origin") || "").trim();
  const dest = (url.searchParams.get("dest") || "").trim();
  const equipment = (url.searchParams.get("equipment") || "Box Truck").trim();

  if (!placeValid(origin) || !placeValid(dest)) {
    return bad('origin and dest are required as "City, ST"', 400);
  }
  if (!EQUIPMENT.includes(equipment)) {
    return bad("equipment must be Box Truck or Power Only", 400);
  }
  if (origin.toLowerCase() === dest.toLowerCase()) {
    return bad("origin and dest must be different", 400);
  }

  // Fail closed: if the limiter's store is unavailable we cannot bound upstream
  // work, so refuse the lookup instead of turning /api/route into an unmetered
  // amplifier against the 2 GiB Valhalla container. The response carries a
  // static reason only — no D1 message, error object or stack.
  let allowed;
  try {
    allowed = await rateLimit(env, clientIp(request) || "local", 30, 60, "route");
  } catch {
    return json({ ok: false, error: "rate_limit_unavailable" }, 503);
  }
  if (!allowed) {
    return json({ ok: false, error: "Too many route lookups. Try again in a minute.", reason: "rate_limit_exceeded" }, 429);
  }

  const key = cacheKey(origin, dest, equipment, env);
  const cached = await readCache(env, key);
  if (cached) {
    // Older cache payloads predate the approximation flags; recompute them so
    // every cache response carries the same explicit metadata.
    const originPlace = resolvePlace(origin);
    const destPlace = resolvePlace(dest);
    return json({
      ...cached,
      ok: true,
      mode: "cache",
      originApprox: !!(originPlace && originPlace.approx),
      destApprox: !!(destPlace && destPlace.approx),
      centroidFallback: !!(originPlace && originPlace.approx) || !!(destPlace && destPlace.approx),
    }, 200);
  }

  const endpoint = routeEndpoint(env && env.VALHALLA_URL);
  if (!endpoint) return fallbackResponse(env, origin, dest, equipment, "upstream_not_configured");

  const originLL = coords(origin);
  const destLL = coords(dest);
  if (!originLL || !destLL) return fallbackResponse(env, origin, dest, equipment, "coordinates_unavailable");

  let res;
  try {
    res = await callUpstream(endpoint, buildRouteRequest({ originLL, destLL, equipment }), env && env.VALHALLA_TOKEN);
  } catch (err) {
    // Oversized GET retry: fail open with a static reason, never a partial URL.
    if (err && err.code === "get_retry_payload_too_long") {
      return fallbackResponse(env, origin, dest, equipment, "upstream_get_retry_too_long");
    }
    const aborted = !!(err && (err.name === "AbortError" || String(err.name || "").includes("Abort")));
    return fallbackResponse(env, origin, dest, equipment, aborted ? "upstream_timeout" : "upstream_unreachable");
  }

  if (!res || !res.ok) return fallbackResponse(env, origin, dest, equipment, "upstream_error");

  let raw;
  try {
    raw = await res.json();
  } catch {
    return fallbackResponse(env, origin, dest, equipment, "upstream_bad_json");
  }
  if (raw && (raw.error_code || raw.error)) {
    return fallbackResponse(env, origin, dest, equipment, "upstream_rejected");
  }

  const trip = summarizeTrip(raw);
  if (trip.miles == null) return fallbackResponse(env, origin, dest, equipment, "upstream_incomplete");

  const payload = basePayload(env, origin, dest, equipment);
  payload.mode = "valhalla";
  payload.miles = trip.miles;
  payload.driveMinutes = trip.driveMinutes;
  payload.hasTolls = trip.hasTolls;
  payload.tollMiles = trip.tollMiles;
  payload.polyline6 = trip.polyline6;
  payload.pointsXY = trip.pointsXY;
  payload.warnings = trip.warnings;

  // Cache the routed result only; fallbacks stay uncached so a recovered
  // upstream is picked up on the next request.
  await writeCache(env, key, payload);
  return json(payload, 200);
}
