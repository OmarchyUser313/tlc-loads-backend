// Offline suite for the the operator truck-route stage.
//
// Run: node --test tests/
// No network, no Wrangler, no Docker: D1 behaviour is exercised against a real
// in-memory node:sqlite database using the actual migration file, and the
// upstream Valhalla call is exercised with stubbed fetch responses.

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import * as V from "../functions/lib/routing/valhalla.js";
import { coords, resolvePlace, CITIES, STATES } from "../functions/lib/routing/city-index.js";
import { onRequestGet, placeValid, cacheKey, cacheVersion, routeEndpoint, getRetryQuery, callUpstream, GET_RETRY_MAX_BYTES, ROUTING_PROFILE_VERSION } from "../functions/api/route.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const MIGRATION = path.join(ROOT, "migrations", "0014_route_cache.sql");
const UI_ROOT = ROOT;

const RATE_TABLE =
  "CREATE TABLE IF NOT EXISTS rate_limits (ip TEXT NOT NULL, bucket INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (ip, bucket));";

// ------------------------------------------------------------------ helpers

function d1From(db) {
  return {
    prepare(sql) {
      let args = [];
      const api = {
        bind(...a) { args = a; return api; },
        async first() { return db.prepare(sql).get(...args) ?? null; },
        async all() { return { results: db.prepare(sql).all(...args) }; },
        async run() { db.prepare(sql).run(...args); return { success: true }; },
      };
      return api;
    },
  };
}

function freshDb({ routeCache = true, rateLimits = true } = {}) {
  const db = new DatabaseSync(":memory:");
  if (rateLimits) db.exec(RATE_TABLE);
  if (routeCache) db.exec(fs.readFileSync(MIGRATION, "utf8"));
  return db;
}

function envFor(db, extra = {}) {
  return Object.assign({ DB: d1From(db) }, extra);
}

async function callRoute(args) {
  const params = new URLSearchParams();
  if (args.origin !== undefined) params.set("origin", args.origin);
  if (args.dest !== undefined) params.set("dest", args.dest);
  if (args.equipment !== undefined) params.set("equipment", args.equipment);
  const request = new Request("https://tlcloads.test/api/route?" + params.toString(), {
    headers: { "cf-connecting-ip": args.ip || "10.0.0.9" },
  });
  const res = await onRequestGet({ request, env: args.env });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text };
}

function withFetch(impl, fn) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  return Promise.resolve()
    .then(fn)
    .finally(() => { globalThis.fetch = original; });
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
}

// Synthetic but structurally real Valhalla trip: two legs, toll manoeuvre.
const GEO = [
  [42.383, -83.102], [42.0, -83.4], [41.664, -83.582], [40.7, -84.1],
  [39.785, -84.2], [39.14, -84.506], [38.225, -85.741], [37.2, -86.2], [36.172, -86.785],
];
const SHAPE_A = V.encodePolyline6(GEO.slice(0, 4));
const SHAPE_B = V.encodePolyline6(GEO.slice(4));

function tripFixture() {
  return {
    units: "miles",
    trip: {
      summary: { length: 538.4, time: 34200, has_toll: true },
      legs: [
        { shape: SHAPE_A, maneuvers: [{ length: 300.2, toll: false }, { length: 36.2, toll: true }] },
        { shape: SHAPE_B, maneuvers: [{ length: 202.0, toll: false }] },
      ],
    },
  };
}

// ------------------------------------------------------------------ migration

test("migration is the single 0014 and purely additive", () => {
  const files = fs.readdirSync(path.join(ROOT, "migrations")).sort();
  assert.equal(files.filter((f) => f.startsWith("0014_")).length, 1);
  assert.equal(files[files.length - 1], "0014_route_cache.sql");
  assert.ok(files.includes("0013_express_payout_ledger.sql"));
  assert.ok(files.includes("0013_rate_history.sql"));
  const sql = fs.readFileSync(MIGRATION, "utf8");
  const statements = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  assert.match(statements, /CREATE TABLE IF NOT EXISTS route_cache/);
  assert.match(statements, /CREATE INDEX IF NOT EXISTS idx_route_cache_lane/);
  assert.match(statements, /CREATE INDEX IF NOT EXISTS idx_route_cache_updated/);
  for (const forbidden of [/\bDROP\b/i, /\bALTER\b/i, /\bDELETE\b/i, /\bUPDATE\b/i, /\bTRUNCATE\b/i]) {
    assert.doesNotMatch(statements, forbidden, "migration must not contain " + forbidden);
  }
});

test("migration applies twice without error and creates the expected columns", () => {
  const db = new DatabaseSync(":memory:");
  const sql = fs.readFileSync(MIGRATION, "utf8");
  db.exec(sql);
  db.exec(sql); // idempotent re-run
  const cols = db.prepare("PRAGMA table_info(route_cache)").all().map((c) => c.name);
  for (const col of ["cache_key", "origin", "dest", "equipment", "mode", "miles", "drive_minutes",
    "has_tolls", "toll_miles", "polyline6", "payload", "osm_extract_date", "created_at", "updated_at"]) {
    assert.ok(cols.includes(col), "missing column " + col);
  }
  const idx = db.prepare("PRAGMA index_list(route_cache)").all().map((r) => r.name);
  assert.ok(idx.includes("idx_route_cache_lane"));
  assert.ok(idx.includes("idx_route_cache_updated"));
});

// ------------------------------------------------------------------ profiles

test("Box Truck profile converts 26 ft / 12'6\" / 8'6\" / 26,000 lb to metric", () => {
  const p = V.truckProfile("Box Truck");
  assert.equal(p.lengthM, 7.925);
  assert.equal(p.heightM, 3.81);
  assert.equal(p.widthM, 2.591);
  assert.equal(p.weightMt, 11.793);
  assert.equal(p.lengthFt, 26);
  assert.equal(p.weightLb, 26000);
});

test("Power Only profile converts 70 ft / 13'6\" / 8'6\" / 48,000 lb to metric", () => {
  const p = V.truckProfile("Power Only");
  assert.equal(p.lengthM, 21.336);
  assert.equal(p.heightM, 4.115);
  assert.equal(p.widthM, 2.591);
  assert.equal(p.weightMt, 21.772);
  assert.equal(p.lengthFt, 70);
  assert.equal(p.weightLb, 48000);
});

test("unknown equipment falls back to the Box Truck profile, never to nothing", () => {
  assert.deepEqual(V.truckProfile("Reefer"), V.truckProfile("Box Truck"));
});

test("buildRouteRequest produces truck costing with the selected profile", () => {
  const body = V.buildRouteRequest({ originLL: [42.383, -83.102], destLL: [36.172, -86.785], equipment: "Power Only" });
  assert.equal(body.locations.length, 2);
  assert.deepEqual([body.locations[0].lat, body.locations[0].lon], [42.383, -83.102]);
  assert.deepEqual([body.locations[1].lat, body.locations[1].lon], [36.172, -86.785]);
  assert.equal(body.costing, "truck");
  assert.equal(body.costing_options.truck.height, 4.115);
  assert.equal(body.costing_options.truck.width, 2.591);
  assert.equal(body.costing_options.truck.length, 21.336);
  assert.equal(body.costing_options.truck.weight, 21.772);
  assert.equal(body.directions_options.units, "miles");
  assert.equal(body.shape_format, "polyline6");
});

// ------------------------------------------------------------------ geometry

test("polyline6 decoder matches the canonical precision-5 vector", () => {
  const pts = V.decodePolyline6("_p~iF~ps|U_ulLnnqC_mqNvxq`@", 5);
  assert.equal(pts.length, 3);
  assert.deepEqual(pts[0].map((n) => Math.round(n * 1e5) / 1e5), [38.5, -120.2]);
  assert.deepEqual(pts[1].map((n) => Math.round(n * 1e5) / 1e5), [40.7, -120.95]);
  assert.deepEqual(pts[2].map((n) => Math.round(n * 1e5) / 1e5), [43.252, -126.453]);
});

test("polyline6 decode/encode round-trips at 1e-6", () => {
  const decoded = V.decodePolyline6(SHAPE_A);
  assert.equal(decoded.length, GEO.slice(0, 4).length);
  decoded.forEach((p, i) => {
    assert.ok(Math.abs(p[0] - GEO[i][0]) < 1e-6, "lat " + i);
    assert.ok(Math.abs(p[1] - GEO[i][1]) < 1e-6, "lon " + i);
  });
  assert.equal(V.encodePolyline6(decoded), SHAPE_A);
  assert.deepEqual(V.decodePolyline6(""), []);
  assert.deepEqual(V.decodePolyline6("!!!"), []);
});

test("Douglas-Peucker keeps endpoints and drops straight-run noise", () => {
  const line = [];
  for (let i = 0; i <= 120; i++) line.push([i * 5, 200 + (i % 2 ? 0.4 : -0.4)]);
  const kept = V.simplifyXY(line, 1.5);
  assert.ok(kept.length < 6, "expected heavy reduction, got " + kept.length);
  assert.deepEqual(kept[0], line[0]);
  assert.deepEqual(kept[kept.length - 1], line[line.length - 1]);
  const sharp = [[0, 0], [50, 60], [100, 0]];
  assert.equal(V.simplifyXY(sharp, 1.5).length, 3);
  assert.deepEqual(V.simplifyXY([[1, 2]], 1.5), [[1, 2]]);
});

test("projector matches Map Option A corners exactly", () => {
  assert.deepEqual(V.projectXY([24.5, -125]), [22, 498]);
  assert.deepEqual(V.projectXY([49.5, -66.5]), [938, 22]);
  assert.deepEqual(V.projectXY([10, -200]), [22, 498]); // clamped before projection
  assert.deepEqual(V.projectXY([60, -50]), [938, 22]);
  const mid = V.projectXY([37, -95.75]);
  assert.ok(mid[0] > 22 && mid[0] < 938 && mid[1] > 22 && mid[1] < 498);
});

test("shapeToPointsXY produces a drawable path inside the map frame", () => {
  const pts = V.shapeToPointsXY(GEO);
  assert.ok(pts.length >= 2);
  const d = V.toPath(pts);
  assert.ok(d.startsWith("M"));
  assert.ok(d.includes("L"));
  for (const p of pts) {
    assert.ok(p[0] >= 22 && p[0] <= 938);
    assert.ok(p[1] >= 22 && p[1] <= 498);
  }
});

// ------------------------------------------------------------------ tolls

test("toll extractor reports the flag and distance, never money", () => {
  const tolls = V.extractTolls(tripFixture());
  assert.equal(tolls.hasTolls, true);
  assert.equal(tolls.tollMiles, 36.2);
  const keys = Object.keys(tolls);
  assert.deepEqual(keys.sort(), ["hasTolls", "tollMiles"]);
  assert.doesNotMatch(JSON.stringify(tolls), /\$\s?\d/);
});

test("toll distance prefers declared toll_length over summed manoeuvres", () => {
  const trip = {
    units: "miles",
    trip: { summary: { length: 100, time: 6000, toll_length: 12.5 }, legs: [{ maneuvers: [{ toll: true, length: 40 }] }] },
  };
  assert.deepEqual(V.extractTolls(trip), { hasTolls: true, tollMiles: 12.5 });
});

test("metric toll distances convert to miles and routes without tolls report zero", () => {
  const km = { units: "kilometers", trip: { summary: { toll_length: 20 } } };
  const res = V.extractTolls(km);
  assert.equal(res.hasTolls, true);
  assert.equal(res.tollMiles, 12.4);
  assert.deepEqual(V.extractTolls({ trip: { summary: { length: 50, time: 3000 }, legs: [] } }), { hasTolls: false, tollMiles: 0 });
});

test("summarizeTrip merges leg shapes without a duplicated joint and keeps route fields", () => {
  const trip = V.summarizeTrip(tripFixture());
  assert.equal(trip.miles, 538.4);
  assert.equal(trip.driveMinutes, 570);
  assert.equal(trip.hasTolls, true);
  assert.equal(trip.tollMiles, 36.2);
  assert.equal(trip.polyline6, V.encodePolyline6(GEO));
  assert.equal(V.decodePolyline6(trip.polyline6).length, GEO.length);
  assert.ok(trip.pointsXY.length >= 2);
  assert.deepEqual(trip.warnings, []);
});

test("summarizeTrip degrades with warnings instead of throwing on bad payloads", () => {
  const empty = V.summarizeTrip({});
  assert.equal(empty.miles, null);
  assert.equal(empty.driveMinutes, null);
  assert.ok(empty.warnings.includes("upstream_missing_distance"));
  assert.equal(V.summarizeTrip(null).miles, null);
});

// ------------------------------------------------------------------ fallback

test("fallback estimate uses the 1.18 road factor at 55 mph", () => {
  const a = coords("Detroit, MI");
  const b = coords("Nashville, TN");
  const straight = V.haversineMiles(a, b);
  assert.ok(straight > 430 && straight < 500, "straight-line Detroit-Nashville out of range: " + straight);
  const est = V.fallbackEstimate(a, b);
  assert.equal(est.miles, Math.round(straight * 1.18));
  assert.equal(V.ROAD_FACTOR, 1.18);
  assert.equal(est.driveMinutes, Math.max(1, Math.round((est.miles / 55) * 60)));
  assert.equal(est.polyline6, null);
  assert.equal(est.hasTolls, false);
  assert.deepEqual(est.pointsXY, [V.projectXY(a), V.projectXY(b)]);
  assert.equal(V.fallbackEstimate(null, b).miles, null);
});

test("city index resolves the published lanes and never invents a state", () => {
  assert.equal(Object.keys(CITIES).length, 902);
  assert.equal(Object.keys(STATES).length, 51);
  assert.deepEqual(coords("detroit, mi"), [42.383, -83.102]);
  assert.deepEqual(coords("Nashville, TN"), [36.172, -86.785]);
  assert.deepEqual(coords("Miami, FL"), [25.775, -80.209]);
  assert.deepEqual(coords("Nowhere, TN"), STATES.TN); // state centroid fallback
  assert.equal(coords("Nowhere, ZZ"), null);
});

// ------------------------------------------------------------------ validation

test("placeValid accepts City, ST and rejects free text", async () => {
  assert.equal(placeValid("Detroit, MI"), true);
  assert.equal(placeValid("St. Louis, MO"), true);
  assert.equal(placeValid("Detroit"), false);
  assert.equal(placeValid("Detroit, Michigan"), false);
  assert.equal(placeValid("Detroit, ZZ"), false);
  assert.equal(placeValid(""), false);
  assert.equal(placeValid(null), false);
});

test("cacheKey and routeEndpoint normalisation", () => {
  const env = { OSM_EXTRACT_DATE: "2026-11-29" };
  assert.equal(
    cacheKey("Detroit,  MI", "nashville, tn", "Box Truck", env),
    "detroit, mi|nashville, tn|box truck|2026-11-29|" + ROUTING_PROFILE_VERSION
  );
  // No extract date is its own bucket, never mixed with a dated key.
  assert.equal(
    cacheKey("Detroit, MI", "Nashville, TN", "Box Truck"),
    "detroit, mi|nashville, tn|box truck|unversioned|" + ROUTING_PROFILE_VERSION
  );
  assert.equal(cacheVersion({}), "unversioned|" + ROUTING_PROFILE_VERSION);
  assert.equal(cacheVersion({ OSM_EXTRACT_DATE: "2026-11-29" }), "2026-11-29|" + ROUTING_PROFILE_VERSION);
  assert.equal(cacheVersion({ OSM_EXTRACT_DATE: "2026-11-29", ROUTING_PROFILE_VERSION: "truck-prof-2" }), "2026-11-29|truck-prof-2");
  assert.notEqual(
    cacheKey("Detroit, MI", "Nashville, TN", "Box Truck", { OSM_EXTRACT_DATE: "2026-11-28" }),
    cacheKey("Detroit, MI", "Nashville, TN", "Box Truck", env)
  );
  assert.equal(routeEndpoint("https://valhalla.example"), "https://valhalla.example/route");
  assert.equal(routeEndpoint("https://valhalla.example/route?x=1"), "https://valhalla.example/route");
  assert.equal(routeEndpoint("http://127.0.0.1:8002"), "http://127.0.0.1:8002/route");
  assert.equal(routeEndpoint("ftp://nope"), "");
  assert.equal(routeEndpoint(""), "");
});

test("400s are clean JSON with no stack trace", async () => {
  const db = freshDb();
  const env = envFor(db);
  const missing = await callRoute({ env, dest: "Nashville, TN" });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.ok, false);
  assert.equal(missing.body.error, 'origin and dest are required as "City, ST"');

  const noState = await callRoute({ env, origin: "Detroit", dest: "Nashville, TN" });
  assert.equal(noState.status, 400);

  const badEquip = await callRoute({ env, origin: "Detroit, MI", dest: "Nashville, TN", equipment: "Reefer" });
  assert.equal(badEquip.status, 400);
  assert.match(badEquip.body.error, /Box Truck or Power Only/);

  const same = await callRoute({ env, origin: "Detroit, MI", dest: "detroit, mi" });
  assert.equal(same.status, 400);

  for (const r of [missing, noState, badEquip, same]) {
    assert.doesNotMatch(r.text, /at .*\.js:\d+/);
    assert.doesNotMatch(r.text, /sqlite|D1_|no such table/i);
  }
});

test("429 when the route scope exceeds 30 lookups per minute", async () => {
  const db = freshDb();
  const bucket = Math.floor(Date.now() / 1000 / 60);
  db.prepare("INSERT INTO rate_limits (ip,bucket,count) VALUES (?,?,?)").run("route:10.0.0.9", bucket, 30);
  const res = await callRoute({ env: envFor(db, { VALHALLA_URL: "https://valhalla.example" }), origin: "Detroit, MI", dest: "Nashville, TN" });
  assert.equal(res.status, 429);
  assert.equal(res.body.ok, false);
  assert.match(res.body.error, /Too many route lookups/);
});

// ------------------------------------------------------------------ handler paths

test("cache hit returns mode cache and never calls upstream", async () => {
  const db = freshDb();
  const env = envFor(db, { VALHALLA_URL: "https://valhalla.example" });
  const cached = {
    ok: true, mode: "valhalla", origin: "Detroit, MI", dest: "Nashville, TN", equipment: "Box Truck",
    truckProfile: V.truckProfile("Box Truck"), miles: 538.4, driveMinutes: 570,
    hasTolls: false, tollMiles: 0, polyline6: SHAPE_A, pointsXY: [[10, 10], [20, 20]],
    warnings: [], osmExtractDate: null, disclaimer: V.DISCLAIMER, attribution: V.ATTRIBUTION,
  };
  db.prepare(
    "INSERT INTO route_cache (cache_key,origin,dest,equipment,mode,miles,drive_minutes,has_tolls,toll_miles,polyline6,payload,osm_extract_date) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(cacheKey("Detroit, MI", "Nashville, TN", "Box Truck", env), "Detroit, MI", "Nashville, TN", "Box Truck", "valhalla",
    538.4, 570, 0, 0, SHAPE_A, JSON.stringify(cached), null);

  let calls = 0;
  await withFetch(async () => { calls++; return jsonResponse(tripFixture()); }, async () => {
    const res = await callRoute({ env, origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, "cache");
    assert.equal(res.body.miles, 538.4);
    assert.equal(res.body.disclaimer, V.DISCLAIMER);
  });
  assert.equal(calls, 0);
});

test("unset VALHALLA_URL fails open to fallback_estimate with HTTP 200", async () => {
  const db = freshDb();
  let calls = 0;
  await withFetch(async () => { calls++; return jsonResponse(tripFixture()); }, async () => {
    const res = await callRoute({ env: envFor(db), origin: "Detroit, MI", dest: "Miami, FL", equipment: "Power Only" });
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.mode, "fallback_estimate");
    assert.ok(res.body.miles > 1000);
    assert.equal(res.body.polyline6, null);
    assert.equal(res.body.pointsXY.length, 2);
    assert.deepEqual(res.body.warnings, ["upstream_not_configured"]);
    assert.equal(res.body.disclaimer, V.DISCLAIMER);
    assert.equal(res.body.attribution, V.ATTRIBUTION);
    assert.equal(res.body.truckProfile.label, "Power Only");
    assert.doesNotMatch(res.text, /valhalla\.example|sqlite|D1_|no such table/i);
  });
  assert.equal(calls, 0);
});

test("upstream 502 fails open to fallback_estimate", async () => {
  const db = freshDb();
  await withFetch(async () => new Response("bad gateway", { status: 502 }), async () => {
    const res = await callRoute({ env: envFor(db, { VALHALLA_URL: "https://valhalla.example" }), origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, "fallback_estimate");
    assert.deepEqual(res.body.warnings, ["upstream_error"]);
    assert.ok(res.body.miles > 400);
  });
});

test("unreachable upstream fails open without leaking the host or error text", async () => {
  const db = freshDb();
  await withFetch(async () => { throw new TypeError("fetch failed: connect ECONNREFUSED 10.1.2.3:8002"); }, async () => {
    const res = await callRoute({ env: envFor(db, { VALHALLA_URL: "https://valhalla.internal.example" }), origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, "fallback_estimate");
    assert.deepEqual(res.body.warnings, ["upstream_unreachable"]);
    assert.doesNotMatch(res.text, /ECONNREFUSED|10\.1\.2\.3|valhalla\.internal/i);
  });
});

test("4 s timeout aborts and fails open to fallback_estimate", async () => {
  const db = freshDb();
  const started = Date.now();
  await withFetch((url, opts) => new Promise((resolve, reject) => {
    const signal = opts && opts.signal;
    if (signal) signal.addEventListener("abort", () => {
      const err = new Error("The operation was aborted");
      err.name = "AbortError";
      reject(err);
    });
  }), async () => {
    const res = await callRoute({ env: envFor(db, { VALHALLA_URL: "https://valhalla.example" }), origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, "fallback_estimate");
    assert.deepEqual(res.body.warnings, ["upstream_timeout"]);
  });
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 3800 && elapsed < 9000, "expected ~4s timeout, got " + elapsed + "ms");
});

test("successful upstream returns valhalla mode, geometry and toll flag, then caches", async () => {
  const db = freshDb();
  let calls = 0;
  const seen = [];
  await withFetch(async (url, opts) => {
    calls++;
    seen.push({ url, opts });
    return jsonResponse(tripFixture());
  }, async () => {
    const env = envFor(db, { VALHALLA_URL: "https://valhalla.example/base", VALHALLA_TOKEN: "stage-token", OSM_EXTRACT_DATE: "2026-11-29" });
    const first = await callRoute({ env, origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(first.status, 200);
    assert.equal(first.body.mode, "valhalla");
    assert.equal(first.body.miles, 538.4);
    assert.equal(first.body.driveMinutes, 570);
    assert.equal(first.body.hasTolls, true);
    assert.equal(first.body.tollMiles, 36.2);
    assert.ok(first.body.polyline6.length > 10);
    assert.ok(first.body.pointsXY.length >= 2);
    assert.equal(first.body.osmExtractDate, "2026-11-29");
    assert.doesNotMatch(first.text, /\$\s?\d/);

    const second = await callRoute({ env, origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(second.body.mode, "cache");
    assert.equal(second.body.miles, 538.4);
  });
  assert.equal(calls, 1, "second request must come from cache");
  assert.equal(seen[0].url, "https://valhalla.example/base/route");
  assert.equal(seen[0].opts.method, "POST");
  assert.equal(seen[0].opts.headers["X-Valhalla-Token"], "stage-token");
  const posted = JSON.parse(seen[0].opts.body);
  assert.equal(posted.costing, "truck");
  assert.equal(posted.costing_options.truck.length, 7.925);
});

test("missing route_cache table is tolerated on read and write", async () => {
  const db = freshDb({ routeCache: false });
  await withFetch(async () => jsonResponse(tripFixture()), async () => {
    const res = await callRoute({ env: envFor(db, { VALHALLA_URL: "https://valhalla.example" }), origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, "valhalla");
    assert.equal(res.body.miles, 538.4);
    assert.doesNotMatch(res.text, /no such table|sqlite/i);
  });
});

test("missing rate_limits table fails closed with 503 and never calls upstream", async () => {
  const db = freshDb({ rateLimits: false });
  let calls = 0;
  await withFetch(async () => { calls++; return jsonResponse(tripFixture()); }, async () => {
    const res = await callRoute({ env: envFor(db, { VALHALLA_URL: "https://valhalla.example" }), origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.status, 503);
    assert.equal(res.body.ok, false);
    assert.equal(res.body.error, "rate_limit_unavailable");
    assert.doesNotMatch(res.text, /no such table|sqlite|D1_|valhalla\.example/i);
    assert.doesNotMatch(res.text, /at .*\.js:\d+/);
  });
  assert.equal(calls, 0, "a degraded limiter must not reach upstream");
});

test("a throwing rate limiter fails closed with a static reason, no D1 text", async () => {
  let calls = 0;
  const env = {
    DB: { prepare() { throw new Error("D1_ERROR: database is locked: SQLITE_BUSY"); } },
    VALHALLA_URL: "https://valhalla.example",
  };
  await withFetch(async () => { calls++; return jsonResponse(tripFixture()); }, async () => {
    const res = await callRoute({ env, origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.status, 503);
    assert.equal(res.body.error, "rate_limit_unavailable");
    assert.doesNotMatch(res.text, /D1_ERROR|SQLITE_BUSY|locked|valhalla\.example/i);
  });
  assert.equal(calls, 0);
});

test("upstream error payload fails open, malformed JSON fails open, incomplete trip fails open", async () => {
  const db = freshDb();
  const env = envFor(db, { VALHALLA_URL: "https://valhalla.example" });
  await withFetch(async () => jsonResponse({ error_code: 442, error: "No path could be found for input" }, 200), async () => {
    const res = await callRoute({ env, origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.body.mode, "fallback_estimate");
    assert.deepEqual(res.body.warnings, ["upstream_rejected"]);
    assert.doesNotMatch(res.text, /No path could be found/);
  });
  await withFetch(async () => jsonResponse({ error_code: 442 }, 400), async () => {
    const res = await callRoute({ env, origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.body.mode, "fallback_estimate");
    assert.deepEqual(res.body.warnings, ["upstream_error"]);
  });
  await withFetch(async () => new Response("<html>oops</html>", { status: 200 }), async () => {
    const res = await callRoute({ env, origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.body.mode, "fallback_estimate");
    assert.deepEqual(res.body.warnings, ["upstream_bad_json"]);
  });
  await withFetch(async () => jsonResponse({ trip: { summary: {}, legs: [] } }), async () => {
    const res = await callRoute({ env, origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.body.mode, "fallback_estimate");
    assert.deepEqual(res.body.warnings, ["upstream_incomplete"]);
  });
});

test("fallbacks are never written to the cache", async () => {
  const db = freshDb();
  await callRoute({ env: envFor(db), origin: "Detroit, MI", dest: "Nashville, TN" });
  const rows = db.prepare("SELECT COUNT(*) AS n FROM route_cache").get();
  assert.equal(rows.n, 0);
});

test("a rebuilt extract changes the cache key and bypasses the old cached route", async () => {
  const db = freshDb();
  const oldEnv = { OSM_EXTRACT_DATE: "2026-11-28" };
  const oldKey = cacheKey("Detroit, MI", "Nashville, TN", "Box Truck", oldEnv);
  const stale = {
    ok: true, mode: "valhalla", origin: "Detroit, MI", dest: "Nashville, TN", equipment: "Box Truck",
    truckProfile: V.truckProfile("Box Truck"), miles: 111.1, driveMinutes: 120,
    hasTolls: false, tollMiles: 0, polyline6: null, pointsXY: [], warnings: [],
    osmExtractDate: "2026-11-28", disclaimer: V.DISCLAIMER, attribution: V.ATTRIBUTION,
  };
  db.prepare(
    "INSERT INTO route_cache (cache_key,origin,dest,equipment,mode,miles,drive_minutes,has_tolls,toll_miles,polyline6,payload,osm_extract_date) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)"
  ).run(oldKey, "Detroit, MI", "Nashville, TN", "Box Truck", "valhalla",
    111.1, 120, 0, 0, null, JSON.stringify(stale), "2026-11-28");

  let calls = 0;
  await withFetch(async () => { calls++; return jsonResponse(tripFixture()); }, async () => {
    const env = envFor(db, { VALHALLA_URL: "https://valhalla.example", OSM_EXTRACT_DATE: "2026-11-29" });
    const res = await callRoute({ env, origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.body.mode, "valhalla", "a new extract must not be served the old route");
    assert.equal(res.body.miles, 538.4);
  });
  assert.equal(calls, 1, "the old-extract entry must be bypassed");

  const keys = db.prepare("SELECT cache_key FROM route_cache").all().map((r) => r.cache_key);
  assert.ok(keys.includes(oldKey), "old entry stays in its own version bucket");
  assert.ok(keys.includes(cacheKey("Detroit, MI", "Nashville, TN", "Box Truck", { OSM_EXTRACT_DATE: "2026-11-29" })));
});

// ------------------------------------------------------------------ GET retry guard

test("GET retry query is capped at 8192 bytes", () => {
  assert.equal(GET_RETRY_MAX_BYTES, 8192);
  const small = getRetryQuery({ locations: [{ lat: 42.383, lon: -83.102 }] });
  assert.ok(small.startsWith("json="));
  assert.ok(new TextEncoder().encode(small).length <= GET_RETRY_MAX_BYTES);
  assert.equal(getRetryQuery({ pad: "x".repeat(GET_RETRY_MAX_BYTES) }), "");
});

test("405 POST with a normal body retries as GET and succeeds", async () => {
  const db = freshDb();
  const seen = [];
  await withFetch(async (url, opts) => {
    seen.push({ url, method: opts.method });
    if (opts.method === "POST") return new Response("", { status: 405 });
    return jsonResponse(tripFixture());
  }, async () => {
    const res = await callRoute({ env: envFor(db, { VALHALLA_URL: "https://valhalla.example" }), origin: "Detroit, MI", dest: "Nashville, TN" });
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, "valhalla");
    assert.equal(res.body.miles, 538.4);
  });
  assert.equal(seen.length, 2);
  assert.equal(seen[1].method, "GET");
  assert.match(seen[1].url, /\?json=/);
  assert.ok(seen[1].url.length <= GET_RETRY_MAX_BYTES + 128);
});

test("an oversized GET retry payload is refused before it is sent", async () => {
  let calls = 0;
  await withFetch(async () => { calls++; return new Response("", { status: 405 }); }, async () => {
    await assert.rejects(
      () => callUpstream("https://valhalla.example/route", { pad: "x".repeat(GET_RETRY_MAX_BYTES) }, ""),
      (err) => err && err.code === "get_retry_payload_too_long"
    );
  });
  assert.equal(calls, 1, "only the original POST is attempted, no oversized GET");
  // The handler maps that code to a static fallback reason and never echoes a URL.
  const src = fs.readFileSync(path.join(ROOT, "functions", "api", "route.js"), "utf8");
  assert.match(src, /err\.code === "get_retry_payload_too_long"[\s\S]{0,120}"upstream_get_retry_too_long"/);
});

// ------------------------------------------------------------------ copy guard

const COPY = {
  label: "Truck-route mileage estimate (OSM/Valhalla)",
  toll: "Toll road on route — cost not included",
  disclaimer: "Route and clearance estimates come from volunteer map data. They may be incomplete or wrong. " +
    "Never rely on this estimate for bridge or legal clearance — verify with the shipper, the route, " +
    "and posted signs before you roll.",
  attribution: "Route data © OpenStreetMap contributors (ODbL)",
};

test("provisional copy strings are exact and shared by backend and UI", () => {
  assert.equal(V.LABEL, COPY.label);
  assert.equal(V.TOLL_LABEL, COPY.toll);
  assert.equal(V.DISCLAIMER, COPY.disclaimer);
  assert.equal(V.ATTRIBUTION, COPY.attribution);

  const uiPath = path.join(UI_ROOT, "public", "assets", "route-ui.js");
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(uiPath, "utf8"), sandbox, { filename: uiPath });
  const UI = sandbox.window.tlcRouteUI;
  assert.ok(UI, "route-ui.js must publish window.tlcRouteUI");
  assert.equal(UI.DISCLAIMER, COPY.disclaimer);
  assert.equal(UI.ATTRIBUTION, COPY.attribution);
  assert.equal(UI.LABEL, COPY.label);
  assert.equal(UI.TOLL_LABEL, COPY.toll);

  const html = UI.renderCard({
    mode: "valhalla", miles: 538.4, driveMinutes: 570, hasTolls: true, tollMiles: 36.2,
    truckProfile: { label: "Box Truck", description: "26 ft box" }, pointsXY: [[10, 10], [20, 20]],
  });
  assert.ok(html.includes(COPY.label));
  assert.ok(html.includes(COPY.toll));
  assert.ok(html.includes(COPY.disclaimer));
  assert.ok(html.includes(COPY.attribution));
  assert.ok(/<a href="https:\/\/www\.openstreetmap\.org\/copyright"[^>]*>Route data © OpenStreetMap contributors \(ODbL\)<\/a>/.test(html));
  assert.doesNotMatch(html, /\$\s?\d/);

  const fallback = UI.renderCard({ mode: "fallback_estimate", miles: 557, driveMinutes: 608, hasTolls: false });
  assert.ok(fallback.includes("Fallback estimate"));
  assert.ok(!fallback.includes(COPY.toll));
});

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

test("no entity suffix, broker self-claim, competitor brand, or dollar figure in shipped sources", () => {
  const files = [
    path.join(ROOT, "functions", "api", "route.js"),
    ...walk(path.join(ROOT, "functions", "lib", "routing")),
    path.join(ROOT, "migrations", "0014_route_cache.sql"),
    path.join(ROOT, "public", "assets", "route-ui.js"),
    path.join(ROOT, "public", "assets", "route-ui.css"),
    path.join(ROOT, "scripts", "build-city-index.mjs"),
  ].filter((f) => /\.(js|mjs|css|html|sql)$/.test(f));

  assert.ok(files.length >= 7, "expected to scan the whole stage, saw " + files.length);

  const brands = [
    "google maps", "mapbox", "here technologies", "tomtom", "tom tom", "pcmiler", "pc*miler",
    "rand mcnally", "truckstop.com", "sylectus", "landstar", "coyote logistics", "uber freight",
    "uberfreight", "loadsmart", "convoy", "rxo", "echo global logistics", "tql",
    "total quality logistics", "c.h. robinson", "chrobinson", "dat load board",
  ];

  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    const rel = path.relative(ROOT, file);
    assert.doesNotMatch(text, /\bLLC\b/i, rel + " must not carry an entity suffix");
    assert.doesNotMatch(text, /broker/i, rel + " must not claim or imply brokerage");
    assert.doesNotMatch(text, /\$\s*\d/, rel + " must not contain a dollar figure");
    for (const brand of brands) {
      assert.ok(!text.toLowerCase().includes(brand), rel + " mentions competitor brand: " + brand);
    }
  }
});

test("route responses expose no cost/price fields", async () => {
  const db = freshDb();
  await withFetch(async () => jsonResponse(tripFixture()), async () => {
    const res = await callRoute({ env: envFor(db, { VALHALLA_URL: "https://valhalla.example" }), origin: "Detroit, MI", dest: "Nashville, TN" });
    const keys = Object.keys(res.body).join(",");
    assert.doesNotMatch(keys, /cost|price|fee|amount|usd/i);
    assert.equal(typeof res.body.hasTolls, "boolean");
  });
});

test("centroid fallback is explicit in resolvePlace and route payload", async () => {
  assert.deepEqual(resolvePlace("Detroit, MI").coords, CITIES["Detroit, MI"]);
  assert.equal(resolvePlace("Detroit, MI").approx, false);
  const unknown = resolvePlace("Nowhere, MI");
  assert.deepEqual(unknown.coords, STATES.MI);
  assert.equal(unknown.approx, true);

  const db = freshDb();
  const res = await callRoute({ env: envFor(db), origin: "Nowhere, MI", dest: "Nashville, TN" });
  assert.equal(res.status, 200);
  assert.equal(res.body.originApprox, true);
  assert.equal(res.body.destApprox, false);
  assert.equal(res.body.centroidFallback, true);
  assert.doesNotMatch(res.text, /\$\s*\d/);
});

test("routeEndpoint rejects remote cleartext http but allows https and loopback http", () => {
  assert.equal(routeEndpoint("http://valhalla.example"), "");
  assert.equal(routeEndpoint("http://192.0.2.10:8002/route"), "");
  assert.equal(routeEndpoint("https://valhalla.example"), "https://valhalla.example/route");
  assert.equal(routeEndpoint("http://127.0.0.1:8002"), "http://127.0.0.1:8002/route");
  assert.equal(routeEndpoint("http://localhost:8002/route"), "http://localhost:8002/route");
  assert.equal(routeEndpoint("http://[::1]:8002"), "http://[::1]:8002/route");
});

test("remote http never calls fetch or sends the token header", async () => {
  let calls = 0;
  const db = freshDb();
  await withFetch(() => { calls += 1; throw new Error("fetch must not run"); }, async () => {
    const res = await callRoute({
      env: envFor(db, { VALHALLA_URL: "http://valhalla.example", VALHALLA_TOKEN: "SECRET123" }),
      origin: "Detroit, MI", dest: "Nashville, TN",
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.mode, "fallback_estimate");
    assert.deepEqual(res.body.warnings, ["upstream_not_configured"]);
    assert.equal(calls, 0);
    assert.doesNotMatch(res.text, /SECRET123/);
  });
});

test("route-ui renders escaped state-center notice and no dollar figure", () => {
  const uiPath = path.join(UI_ROOT, "public", "assets", "route-ui.js");
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(uiPath, "utf8"), sandbox, { filename: uiPath });
  const html = sandbox.window.tlcRouteUI.renderCard({
    mode: "valhalla", miles: 100, driveMinutes: 120, originApprox: true, destApprox: false,
    hasTolls: false, warnings: [], pointsXY: [[1, 1], [2, 2]],
  });
  assert.match(html, /State-center estimate: origin is not in the local city index/);
  assert.doesNotMatch(html, /\$\s*\d/);
  const both = sandbox.window.tlcRouteUI.renderCard({
    mode: "valhalla", miles: 100, driveMinutes: 120, originApprox: true, destApprox: true,
    hasTolls: false, warnings: [], pointsXY: [[1, 1], [2, 2]],
  });
  assert.match(both, /origin and destination are not in the local city index/);
});
