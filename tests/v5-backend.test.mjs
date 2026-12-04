// TLC Loads v5 — offline backend + geo-index tests (brief cos-07).
//
// No network, no deploy, no production D1, no money, no secrets. node:sqlite
// stands in for D1. Every route is called directly as a Pages Function would.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const D = new URL("..", import.meta.url);
const read = (p) => readFileSync(new URL(p, D), "utf8");

// ---------- D1 stand-in -------------------------------------------------
function d1(db) {
  return {
    prepare(sql) {
      const st = db.prepare(sql);
      const wrap = (...args) => ({
        run: () => { const r = st.run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
        first: () => st.get(...args),
        all: () => ({ results: st.all(...args) }),
      });
      return { bind: wrap, run: wrap().run, first: wrap().first, all: wrap().all };
    },
  };
}

function freshDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(read("schema.sql"));
  return { db, D1: d1(db) };
}

function statements(sql) {
  return sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n")
    .split(";").map((s) => s.trim()).filter(Boolean);
}

// ---------- request / response helpers ---------------------------------
function req(body, opts = {}) {
  const headers = { "cf-connecting-ip": opts.ip || "198.51.100.7", ...(opts.headers || {}) };
  const h = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    url: opts.url || "https://example.test/api/posts",
    method: opts.method || "POST",
    headers: { get: (k) => (h.has(String(k).toLowerCase()) ? h.get(String(k).toLowerCase()) : null) },
    json: async () => body,
  };
}

const adminReq = (opts = {}) => req(null, { method: "GET", url: "https://example.test/api/admin/x", ...opts });

const routes = {
  posts: await import("../functions/api/posts.js"),
  manage: await import("../functions/api/posts/[id]/manage.js"),
  event: await import("../functions/api/posts/[id]/event.js"),
  carriers: await import("../functions/api/carriers.js"),
  adminCarriers: await import("../functions/api/admin/carriers.js"),
  dispatch: await import("../functions/api/dispatch-requests.js"),
  adminDispatch: await import("../functions/api/admin/dispatch-requests.js"),
  adminPosts: await import("../functions/api/admin/posts/index.js"),
  db: await import("../functions/lib/db.js"),
};

const LEGACY_KEYS = [
  "id", "origin", "dest", "miles", "originPoster", "boardPoster", "rateNote",
  "equip", "weight", "rate", "pickup", "company", "escrow", "net30", "terms",
  "escrowApproved", "depositState", "commodity", "status", "isNew", "postedDays",
  "verified", "daysToPay", "rating", "reviews", "authDays", "phone", "created_at",
  "shared", "boosted",
];
const V5_KEYS = [
  "brokerPhone", "brokerEmail", "notes", "truckLength", "sourceRef",
  "postedMinutesAgo", "viewsCount", "contactClicks",
];

function validPost(over = {}) {
  return {
    origin: "Detroit, MI", dest: "Nashville, TN", miles: 530, rate: 1450,
    pickup_window: "ASAP", equipment: "Dry Van", weight: "42,000 lbs",
    contact: "Acme Freight", terms: "net30", ...over,
  };
}

async function createLoad(env, over = {}, ip = "203.0.113.1") {
  const res = await routes.posts.onRequestPost({ env, request: req(validPost(over), { ip }) });
  const j = await res.json();
  return { res, j };
}

// ---------- 1. GET /api/posts contract ---------------------------------
test("V5-01 GET /api/posts keeps every legacy field and adds the v5 fields", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const res = await routes.posts.onRequestGet({ env: { DB: D1 } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(Array.isArray(body.posts), true);
  const p = body.posts.find((x) => x.id === j.id);
  assert.ok(p, "created load is listed");
  for (const k of LEGACY_KEYS) assert.ok(k in p, "legacy key present: " + k);
  for (const k of V5_KEYS) assert.ok(k in p, "v5 key present: " + k);
  db.close();
});

test("V5-02 commodity and phone fall back exactly as specified", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const b = await (await routes.posts.onRequestGet({ env: { DB: D1 } })).json();
  const p = b.posts.find((x) => x.id === j.id);
  assert.equal(p.commodity, "General freight");
  assert.equal(p.phone, "(555) 010-0100");
  assert.equal(p.brokerPhone, "");
  assert.equal(p.brokerEmail, "");
  assert.equal(p.notes, "");
  assert.equal(p.truckLength, "");
  assert.equal(p.sourceRef, "");
  assert.equal(p.viewsCount, 0);
  assert.equal(p.contactClicks, 0);
  db.close();
});

test("V5-03 stored broker contact, commodity and counters surface unchanged", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 }, {
    commodity: "Steel coils", notes: "Dock 4, no touch freight",
    broker_phone: "(313) 555-0142", broker_email: "dispatch@example.com",
    truck_length: "53 ft", source_ref: "REF-88213",
  });
  db.prepare("UPDATE posts SET views_count=7, contact_clicks=3 WHERE id=?").run(j.id);
  const b = await (await routes.posts.onRequestGet({ env: { DB: D1 } })).json();
  const p = b.posts.find((x) => x.id === j.id);
  assert.equal(p.commodity, "Steel coils");
  assert.equal(p.notes, "Dock 4, no touch freight");
  assert.equal(p.brokerPhone, "(313) 555-0142");
  assert.equal(p.phone, "(313) 555-0142");
  assert.equal(p.brokerEmail, "dispatch@example.com");
  assert.equal(p.truckLength, "53 ft");
  assert.equal(p.sourceRef, "REF-88213");
  assert.equal(p.viewsCount, 7);
  assert.equal(p.contactClicks, 3);
  db.close();
});

// ---------- 2. age arithmetic ------------------------------------------
test("V5-04 postedMinutesAgo/postedDays come from SQLite UTC created_at", async () => {
  const { D1, db } = freshDb();
  db.prepare("INSERT INTO posts (origin,dest,rate,pickup_window,status,created_at) VALUES ('A, MI','B, TN',900,'ASAP','open',datetime('now','-125 minutes'))").run();
  const b = await (await routes.posts.onRequestGet({ env: { DB: D1 } })).json();
  const p = b.posts[0];
  assert.ok(p.postedMinutesAgo >= 124 && p.postedMinutesAgo <= 126, "~125 minutes, got " + p.postedMinutesAgo);
  assert.equal(p.postedDays, Math.floor(p.postedMinutesAgo / 1440));
  assert.equal(p.postedDays, 0);
  assert.equal(p.isNew, true);
  db.close();
});

test("V5-05 a two-day-old load reports postedDays=2 and isNew=false", async () => {
  const { D1, db } = freshDb();
  db.prepare("INSERT INTO posts (origin,dest,rate,pickup_window,status,created_at) VALUES ('A, MI','B, TN',900,'ASAP','open',datetime('now','-2 days','-30 minutes'))").run();
  const b = await (await routes.posts.onRequestGet({ env: { DB: D1 } })).json();
  const p = b.posts[0];
  assert.equal(p.postedDays, 2, "got " + p.postedMinutesAgo + " minutes");
  assert.equal(p.isNew, false);
  db.close();
});

test("V5-06 future/blank created_at clamp to zero, never negative", () => {
  assert.equal(routes.db.postedMinutesAgo("2099-01-01 00:00:00", Date.UTC(2026, 10, 27)), 0);
  assert.equal(routes.db.postedMinutesAgo("", Date.UTC(2026, 10, 27)), 0);
  assert.equal(routes.db.postedMinutesAgo(null, Date.UTC(2026, 10, 27)), 0);
});

test("V5-07 parseSqliteUtc reads SQLite text as UTC, not local time", () => {
  assert.equal(routes.db.parseSqliteUtc("2026-11-27 12:00:00"), Date.UTC(2026, 10, 27, 12, 0, 0));
  assert.equal(routes.db.parseSqliteUtc("2026-11-27T12:00:00Z"), Date.UTC(2026, 10, 27, 12, 0, 0));
  assert.equal(routes.db.parseSqliteUtc("2026-11-27"), Date.UTC(2026, 10, 27));
  assert.equal(routes.db.parseSqliteUtc("not a date"), null);
});

// ---------- 3. POST /api/posts ----------------------------------------
test("V5-08 public post returns 201, the post and a one-time manage token/URL", async () => {
  const { D1, db } = freshDb();
  const { res, j } = await createLoad({ DB: D1 }, { broker_phone: "(313) 555-0100" });
  assert.equal(res.status, 201);
  assert.equal(j.ok, true);
  assert.match(j.manageToken, /^[0-9a-f]{48}$/);
  assert.equal(j.manageUrl, "/#manage=" + j.id + ":" + j.manageToken);
  assert.equal(j.post.origin, "Detroit, MI");
  assert.equal(j.post.brokerPhone, "(313) 555-0100");
  assert.equal(j.post.manage_token_hash, undefined, "hash never serialized");
  db.close();
});

test("V5-09 only the SHA-256 hash of the manage token is stored", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const row = db.prepare("SELECT manage_token_hash FROM posts WHERE id=?").get(j.id);
  const expected = createHash("sha256").update(j.manageToken).digest("hex");
  assert.equal(row.manage_token_hash, expected);
  assert.notEqual(row.manage_token_hash, j.manageToken);
  db.close();
});

test("V5-10 bad broker email/phone are rejected and nothing is written", async () => {
  const { D1, db } = freshDb();
  for (const over of [{ broker_email: "not-an-email" }, { broker_phone: "call me" }, { broker_email: "a@b" }]) {
    const res = await routes.posts.onRequestPost({ env: { DB: D1 }, request: req(validPost(over), { ip: "203.0.113.44" }) });
    assert.equal(res.status, 400, JSON.stringify(over));
    const j = await res.json();
    assert.equal(j.ok, false);
    assert.ok(j.details.length > 0);
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM posts").get().n, 0);
  db.close();
});

test("V5-11 duplicate load still returns 409 (legacy rule intact)", async () => {
  const { D1, db } = freshDb();
  await createLoad({ DB: D1 });
  const res = await routes.posts.onRequestPost({ env: { DB: D1 }, request: req(validPost(), { ip: "203.0.113.45" }) });
  assert.equal(res.status, 409);
  db.close();
});

// ---------- 4. manage --------------------------------------------------
test("V5-12 manage rejects a wrong token with 403 and changes nothing", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const res = await routes.manage.onRequestPost({
    env: { DB: D1 }, params: { id: String(j.id) },
    request: req({ token: "f".repeat(48), action: "cover" }, { ip: "203.0.113.50" }),
  });
  assert.equal(res.status, 403);
  assert.equal(db.prepare("SELECT status FROM posts WHERE id=?").get(j.id).status, "open");
  db.close();
});

test("V5-13 manage requires a real-looking token and a known action", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const noToken = await routes.manage.onRequestPost({ env: { DB: D1 }, params: { id: String(j.id) }, request: req({ action: "cover" }) });
  assert.equal(noToken.status, 400);
  const shortToken = await routes.manage.onRequestPost({ env: { DB: D1 }, params: { id: String(j.id) }, request: req({ token: "abc", action: "cover" }) });
  assert.equal(shortToken.status, 400);
  const badAction = await routes.manage.onRequestPost({ env: { DB: D1 }, params: { id: String(j.id) }, request: req({ token: "a".repeat(48), action: "delete" }) });
  assert.equal(badAction.status, 400);
  db.close();
});

test("V5-14 manage update writes only validated fields", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const res = await routes.manage.onRequestPost({
    env: { DB: D1 }, params: { id: String(j.id) },
    request: req({
      token: j.manageToken, action: "update",
      rate: 1600, pickup_window: "Tue Dec 2", notes: "Appointment required",
      broker_phone: "(615) 555-0199", broker_email: "ops@example.com",
    }, { ip: "203.0.113.51" }),
  });
  assert.equal(res.status, 200);
  const out = await res.json();
  assert.equal(out.ok, true);
  assert.equal(out.status, "open");
  assert.equal(out.post.rate, 1600);
  assert.equal(out.post.pickup, "Tue Dec 2");
  assert.equal(out.post.notes, "Appointment required");
  assert.equal(out.post.brokerPhone, "(615) 555-0199");
  assert.equal(out.post.brokerEmail, "ops@example.com");
  assert.equal(out.post.phone, "(615) 555-0199");
  db.close();
});

test("V5-15 manage update rejects bad values, empty updates and keeps old data", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const bad = await routes.manage.onRequestPost({
    env: { DB: D1 }, params: { id: String(j.id) },
    request: req({ token: j.manageToken, action: "update", rate: 50, pickup_window: "" }, { ip: "203.0.113.52" }),
  });
  assert.equal(bad.status, 400);
  const empty = await routes.manage.onRequestPost({
    env: { DB: D1 }, params: { id: String(j.id) },
    request: req({ token: j.manageToken, action: "update" }, { ip: "203.0.113.53" }),
  });
  assert.equal(empty.status, 400);
  assert.equal(db.prepare("SELECT rate FROM posts WHERE id=?").get(j.id).rate, 1450);
  db.close();
});

test("V5-16 manage cover hides the load from the board; reopen brings it back", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const cover = await routes.manage.onRequestPost({
    env: { DB: D1 }, params: { id: String(j.id) },
    request: req({ token: j.manageToken, action: "cover" }, { ip: "203.0.113.54" }),
  });
  assert.equal(cover.status, 200);
  const covered = await cover.json();
  assert.equal(covered.status, "covered");
  assert.equal(covered.post.status, "Covered");
  let list = await (await routes.posts.onRequestGet({ env: { DB: D1 } })).json();
  assert.equal(list.posts.some((p) => p.id === j.id), false, "covered load is off the open board");

  const reopen = await routes.manage.onRequestPost({
    env: { DB: D1 }, params: { id: String(j.id) },
    request: req({ token: j.manageToken, action: "reopen" }, { ip: "203.0.113.55" }),
  });
  assert.equal((await reopen.json()).status, "open");
  list = await (await routes.posts.onRequestGet({ env: { DB: D1 } })).json();
  assert.equal(list.posts.some((p) => p.id === j.id), true);
  db.close();
});

test("V5-17 manage on an unknown load is 404", async () => {
  const { D1, db } = freshDb();
  const res = await routes.manage.onRequestPost({
    env: { DB: D1 }, params: { id: "9999" },
    request: req({ token: "a".repeat(48), action: "cover" }, { ip: "203.0.113.56" }),
  });
  assert.equal(res.status, 404);
  db.close();
});

// ---------- 5. events --------------------------------------------------
test("V5-18 view and contact events increment their own counters", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const v1 = await (await routes.event.onRequestPost({ env: { DB: D1 }, params: { id: String(j.id) }, request: req({ type: "view" }, { ip: "203.0.113.60" }) })).json();
  const v2 = await (await routes.event.onRequestPost({ env: { DB: D1 }, params: { id: String(j.id) }, request: req({ type: "view" }, { ip: "203.0.113.61" }) })).json();
  assert.equal(v1.viewsCount, 1);
  assert.equal(v2.viewsCount, 2);
  const c = await (await routes.event.onRequestPost({ env: { DB: D1 }, params: { id: String(j.id) }, request: req({ type: "contact" }, { ip: "203.0.113.62" }) })).json();
  assert.equal(c.contactClicks, 1);
  assert.equal(c.viewsCount, 2);
  db.close();
});

test("V5-19 events reject unknown types and unknown loads", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const bad = await routes.event.onRequestPost({ env: { DB: D1 }, params: { id: String(j.id) }, request: req({ type: "click" }) });
  assert.equal(bad.status, 400);
  const missing = await routes.event.onRequestPost({ env: { DB: D1 }, params: { id: "4242" }, request: req({ type: "view" }, { ip: "203.0.113.63" }) });
  assert.equal(missing.status, 404);
  db.close();
});

test("V5-20 event responses carry counters only — no PII, no reader identity", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const j2 = await (await routes.event.onRequestPost({ env: { DB: D1 }, params: { id: String(j.id) }, request: req({ type: "view" }, { ip: "203.0.113.64" }) })).json();
  assert.deepEqual(Object.keys(j2).sort(), ["contactClicks", "ok", "viewsCount"]);
  const raw = db.prepare("SELECT * FROM posts WHERE id=?").get(j.id);
  assert.equal("ip" in raw, false);
  db.close();
});

test("V5-21 GET /api/posts never exposes the manage token or its hash", async () => {
  const { D1, db } = freshDb();
  const { j } = await createLoad({ DB: D1 });
  const text = JSON.stringify(await (await routes.posts.onRequestGet({ env: { DB: D1 } })).json());
  assert.equal(text.includes("manage_token_hash"), false);
  assert.equal(text.includes(j.manageToken), false);
  db.close();
});

// ---------- 6. carriers ------------------------------------------------
test("V5-22 carrier signup stores the row and returns 201", async () => {
  const { D1, db } = freshDb();
  const res = await routes.carriers.onRequestPost({
    env: { DB: D1 },
    request: req({
      company: "Northline Transport", equipment: "Dry Van", lanes: "MI-TN",
      contact: "Sam Ray (313) 555-0111", mc_dot: "MC 123456",
      home_base: "Westland, MI", truck_length: "53 ft", max_weight: 44000,
    }, { ip: "203.0.113.70" }),
  });
  assert.equal(res.status, 201);
  const j = await res.json();
  assert.equal(j.ok, true);
  const row = db.prepare("SELECT * FROM carriers WHERE id=?").get(j.id);
  assert.equal(row.company, "Northline Transport");
  assert.equal(row.max_weight, "44000");
  assert.equal(row.status, "new");
  db.close();
});

test("V5-23 carrier validation rejects missing fields", async () => {
  const { D1, db } = freshDb();
  const res = await routes.carriers.onRequestPost({ env: { DB: D1 }, request: req({ company: "" }, { ip: "203.0.113.71" }) });
  assert.equal(res.status, 400);
  const j = await res.json();
  assert.ok(j.details.some((d) => /equipment is required/.test(d)));
  assert.ok(j.details.some((d) => /MC or DOT/.test(d)));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM carriers").get().n, 0);
  db.close();
});

test("V5-24 carrier signup refuses COI / factoring / banking keys outright", async () => {
  const { D1, db } = freshDb();
  const bodies = [
    { ...validCarrier(), coi_url: "https://example.com/coi.pdf" },
    { ...validCarrier(), factoring_login: "user:pass" },
    { ...validCarrier(), bank_account: "12345678" },
    { ...validCarrier(), routing_number: "021000021" },
  ];
  for (const body of bodies) {
    const res = await routes.carriers.onRequestPost({ env: { DB: D1 }, request: req(body, { ip: "203.0.113.72" }) });
    assert.equal(res.status, 400, JSON.stringify(Object.keys(body)));
    const j = await res.json();
    assert.ok(j.details.join(" ").includes("we never ask for COI, factoring login or banking details"));
  }
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM carriers").get().n, 0);
  const cols = db.prepare("PRAGMA table_info(carriers)").all().map((c) => c.name);
  for (const bad of ["coi", "coi_url", "factoring", "bank_account", "routing_number"]) {
    assert.equal(cols.includes(bad), false, "no " + bad + " column");
  }
  db.close();
});

function validCarrier(over = {}) {
  return { company: "Acme Carrier", equipment: "Reefer", contact: "ops (555) 555-0100", mc_dot: "DOT 987654", ...over };
}

test("V5-25 max weight and MC/DOT are validated", async () => {
  const { D1, db } = freshDb();
  const badWeight = await routes.carriers.onRequestPost({ env: { DB: D1 }, request: req(validCarrier({ max_weight: "heavy" }), { ip: "203.0.113.73" }) });
  assert.equal(badWeight.status, 400);
  const badMc = await routes.carriers.onRequestPost({ env: { DB: D1 }, request: req(validCarrier({ mc_dot: "ABCDEF" }), { ip: "203.0.113.74" }) });
  assert.equal(badMc.status, 400);
  const ok = await routes.carriers.onRequestPost({ env: { DB: D1 }, request: req(validCarrier({ max_weight: 44000 }), { ip: "203.0.113.75" }) });
  assert.equal(ok.status, 201);
  db.close();
});

test("V5-26 carrier signup is rate limited per IP", async () => {
  const { D1, db } = freshDb();
  const statuses = [];
  for (let i = 0; i < 6; i++) {
    const res = await routes.carriers.onRequestPost({ env: { DB: D1 }, request: req(validCarrier({ company: "Carrier " + i }), { ip: "203.0.113.76" }) });
    statuses.push(res.status);
  }
  assert.deepEqual(statuses.slice(0, 5), [201, 201, 201, 201, 201]);
  assert.equal(statuses[5], 429);
  db.close();
});

test("V5-27 admin carriers requires the secret and lists rows", async () => {
  const { D1, db } = freshDb();
  const env = { DB: D1, ADMIN_SECRET: "test-admin-secret" };
  await routes.carriers.onRequestPost({ env, request: req(validCarrier(), { ip: "203.0.113.77" }) });

  const no = await routes.adminCarriers.onRequestGet({ env, request: adminReq() });
  assert.equal(no.status, 401);
  const wrong = await routes.adminCarriers.onRequestGet({ env, request: adminReq({ headers: { "x-admin-secret": "nope" } }) });
  assert.equal(wrong.status, 401);
  const yes = await routes.adminCarriers.onRequestGet({ env, request: adminReq({ headers: { "x-admin-secret": "test-admin-secret" } }) });
  assert.equal(yes.status, 200);
  const j = await yes.json();
  assert.equal(j.ok, true);
  assert.equal(j.count, 1);
  assert.equal(j.carriers[0].company, "Acme Carrier");
  db.close();
});

// ---------- 7. dispatch requests --------------------------------------
test("V5-28 dispatch request is stored and shows the load lane in admin", async () => {
  const { D1, db } = freshDb();
  const env = { DB: D1, ADMIN_SECRET: "test-admin-secret" };
  const { j: load } = await createLoad(env);
  const res = await routes.dispatch.onRequestPost({
    env, request: req({ load_id: load.id, carrier_name: "Northline", contact: "(313) 555-0111", mc_dot: "MC 123456", equipment: "Dry Van" }, { ip: "203.0.113.80" }),
  });
  assert.equal(res.status, 201);
  const j = await res.json();
  assert.equal(j.ok, true);

  const list = await (await routes.adminDispatch.onRequestGet({ env, request: adminReq({ headers: { "x-admin-secret": "test-admin-secret" } }) })).json();
  assert.equal(list.count, 1);
  assert.equal(list.dispatchRequests[0].load_origin, "Detroit, MI");
  assert.equal(list.dispatchRequests[0].load_dest, "Nashville, TN");
  db.close();
});

test("V5-29 dispatch request rejects unknown loads and missing fields", async () => {
  const { D1, db } = freshDb();
  const env = { DB: D1 };
  const missing = await routes.dispatch.onRequestPost({ env, request: req({ load_id: 1 }, { ip: "203.0.113.81" }) });
  assert.equal(missing.status, 400);
  const unknown = await routes.dispatch.onRequestPost({ env, request: req({ load_id: 999, carrier_name: "X", contact: "y" }, { ip: "203.0.113.82" }) });
  assert.equal(unknown.status, 404);
  db.close();
});

test("V5-30 admin dispatch list is secret-gated", async () => {
  const { D1, db } = freshDb();
  const env = { DB: D1, ADMIN_SECRET: "test-admin-secret" };
  assert.equal((await routes.adminDispatch.onRequestGet({ env, request: adminReq() })).status, 401);
  assert.equal((await routes.adminDispatch.onRequestGet({ env, request: adminReq({ headers: { "x-admin-secret": "test-admin-secret" } }) })).status, 200);
  db.close();
});

// ---------- 8. admin posts --------------------------------------------
test("V5-31 admin pull can populate broker phone/email/length/ref", async () => {
  const { D1, db } = freshDb();
  const env = { DB: D1, ADMIN_SECRET: "test-admin-secret" };
  const res = await routes.adminPosts.onRequestPost({
    env,
    request: req({
      origin: "Laredo, TX", dest: "Detroit, MI", rate: 3200, pickup_window: "ASAP",
      equipment: "Reefer", poster_contact: "Border Line Logistics",
      commodity: "Produce", notes: "Temp 34F", broker_phone: "(956) 555-0123",
      broker_email: "loads@example.com", truck_length: "53 ft", source_ref: "BL-5521",
    }, { headers: { "x-admin-secret": "test-admin-secret" }, ip: "203.0.113.90" }),
  });
  assert.equal(res.status, 201);
  const j = await res.json();
  assert.equal(j.post.brokerPhone, "(956) 555-0123");
  assert.equal(j.post.commodity, "Produce");
  const list = await (await routes.posts.onRequestGet({ env })).json();
  const p = list.posts.find((x) => x.id === j.id);
  assert.equal(p.brokerEmail, "loads@example.com");
  assert.equal(p.truckLength, "53 ft");
  assert.equal(p.sourceRef, "BL-5521");
  assert.equal(p.notes, "Temp 34F");
  db.close();
});

test("V5-32 admin post create still requires the admin secret", async () => {
  const { D1, db } = freshDb();
  const res = await routes.adminPosts.onRequestPost({ env: { DB: D1, ADMIN_SECRET: "test-admin-secret" }, request: req({ origin: "A", dest: "B", pickup_window: "ASAP" }) });
  assert.equal(res.status, 401);
  db.close();
});

// ---------- 9. migration safety ---------------------------------------
test("V5-33 migration 0012 applies to a legacy posts table without touching rows", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, origin TEXT NOT NULL, dest TEXT NOT NULL,
      miles INTEGER, equipment TEXT, weight TEXT, rate INTEGER NOT NULL, pickup_window TEXT NOT NULL,
      poster_contact TEXT, terms TEXT NOT NULL DEFAULT 'net30', status TEXT NOT NULL DEFAULT 'open',
      moderation_flag INTEGER NOT NULL DEFAULT 0, escrow_approved INTEGER NOT NULL DEFAULT 0,
      deposit_state TEXT NOT NULL DEFAULT 'none', origin_poster TEXT, board_poster TEXT, rate_note TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE rate_limits (ip TEXT NOT NULL, bucket INTEGER NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (ip,bucket));
  `);
  db.prepare("INSERT INTO posts (origin,dest,rate,pickup_window) VALUES (?,?,?,?)").run("Detroit, MI", "Nashville, TN", 1450, "Mon Dec 1");

  for (const stmt of statements(read("migrations/0012_v5_loadboard.sql"))) db.exec(stmt);

  const row = db.prepare("SELECT * FROM posts").get();
  assert.equal(row.origin, "Detroit, MI");
  assert.equal(row.dest, "Nashville, TN");
  assert.equal(row.rate, 1450);
  assert.equal(row.status, "open");
  assert.equal(row.views_count, 0);
  assert.equal(row.contact_clicks, 0);
  assert.equal(row.manage_token_hash, null);
  assert.equal(row.commodity, null);
  const cols = db.prepare("PRAGMA table_info(posts)").all().map((c) => c.name);
  for (const c of ["commodity", "notes", "broker_phone", "broker_email", "truck_length", "source_ref", "manage_token_hash", "views_count", "contact_clicks"]) {
    assert.ok(cols.includes(c), "posts." + c);
  }
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  assert.ok(tables.includes("carriers") && tables.includes("dispatch_requests"));
  db.close();
});

test("V5-34 migration is additive only and schema.sql stays in sync", () => {
  const sql = read("migrations/0012_v5_loadboard.sql");
  const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  for (const destructive of [/\bDROP\b/i, /\bDELETE\b/i, /\bTRUNCATE\b/i, /\bUPDATE\b/i, /RENAME\s+TO/i]) {
    assert.equal(destructive.test(code), false, "no destructive statement: " + destructive);
  }
  const schema = read("schema.sql");
  for (const c of ["commodity", "notes", "broker_phone", "broker_email", "truck_length", "source_ref", "manage_token_hash", "views_count", "contact_clicks"]) {
    assert.ok(sql.includes(c), "migration has " + c);
    assert.ok(schema.includes(c), "schema has " + c);
  }
  for (const t of ["carriers", "dispatch_requests"]) {
    assert.ok(sql.includes("CREATE TABLE IF NOT EXISTS " + t));
    assert.ok(schema.includes("CREATE TABLE IF NOT EXISTS " + t));
  }
});

// ---------- 10. service worker ----------------------------------------
test("V5-35 service worker bumps to v5, caches the geo index and never caches /api/*", () => {
  const sw = read("public/sw.js");
  assert.ok(sw.includes("const CACHE_VERSION = 'tlc-shell-v6'"));
  assert.ok(sw.includes("'/assets/us-cities.js'"));
  assert.ok(sw.indexOf("'/assets/us-cities.js'") > sw.indexOf("'/assets/app.js'"));
  assert.ok(sw.includes("url.pathname.indexOf('/api/') === 0"));
  const apiBlock = sw.slice(sw.indexOf("url.pathname.indexOf('/api/') === 0"), sw.indexOf("// Page navigations"));
  assert.ok(apiBlock.includes("fetch(req)"));
  assert.equal(/caches\.open|cache\.put|cache\.add/.test(apiBlock), false, "/api/* path never touches a cache");
});

// ---------- 11. US geo index ------------------------------------------
function loadGeo() {
  const src = read("public/assets/us-cities.js");
  const win = {};
  new Function("window", src)(win);
  return { win, src };
}

test("V5-36 geo index is self-contained, under 45 KB, 350+ cities and all 48 states", () => {
  const { win, src } = loadGeo();
  const bytes = statSync(new URL("public/assets/us-cities.js", D)).size;
  assert.ok(bytes < 45 * 1024, "size " + bytes);
  assert.ok(win.TLC_US_CITIES && win.tlcGeo);
  assert.ok(win.tlcGeo.cityCount >= 350, "cityCount " + win.tlcGeo.cityCount);
  assert.equal(win.tlcGeo.cityCount, Object.keys(win.TLC_US_CITIES).length);
  const contiguous = ["AL","AZ","AR","CA","CO","CT","DE","FL","GA","ID","IL","IN","IA","KS","KY","LA","ME","MD","MA","MI","MN","MS","MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY"];
  assert.equal(contiguous.length, 48);
  for (const st of contiguous) assert.ok(win.TLC_US_STATES[st], "state centroid " + st);
  assert.equal(/fetch\s*\(|XMLHttpRequest|sendBeacon|import\s*\(/.test(src), false, "no network APIs");
});

test("V5-37 geo lookup is case-insensitive, falls back to the state, never invents a point", () => {
  const { win } = loadGeo();
  const g = win.tlcGeo;
  assert.deepEqual(g.coords("Detroit, MI"), g.coords("detroit,mi"));
  assert.deepEqual(g.coords(" DETROIT , MI "), g.coords("Detroit, MI"));
  assert.deepEqual(g.coords("Detroit, MI"), [42.383037, -83.102237]);
  assert.deepEqual(g.coords("Nowhere, MI"), win.TLC_US_STATES.MI);
  assert.deepEqual(g.coords("MI"), win.TLC_US_STATES.MI);
  assert.equal(g.coords("Nowhere, ZZ"), null);
  assert.equal(g.coords(""), null);
  assert.equal(g.coords(null), null);
  assert.equal(g.estRoadMiles("Nowhere, ZZ", "Detroit, MI"), null);
});

test("V5-38 ten real highway lanes land within 10% of published mileage", () => {
  const { win } = loadGeo();
  const g = win.tlcGeo;
  const lanes = [
    ["Detroit, MI", "Nashville, TN", 530],
    ["Antioch, TN", "Hebron, KY", 280],
    ["Lapeer, MI", "West Point, MS", 860],
    ["Chicago, IL", "Dallas, TX", 967],
    ["Laredo, TX", "Detroit, MI", 1560],
    ["Atlanta, GA", "Miami, FL", 663],
    ["Louisville, KY", "Columbus, OH", 215],
    ["Indianapolis, IN", "Knoxville, TN", 360],
    ["Nashville, TN", "Atlanta, GA", 250],
    ["Bolingbrook, IL", "Ontario, CA", 2005],
  ];
  const report = [];
  for (const [a, b, expected] of lanes) {
    const got = g.estRoadMiles(a, b);
    const pct = Math.abs(got - expected) / expected;
    report.push(a + " -> " + b + " = " + got + " mi (expected ~" + expected + ", " + (pct * 100).toFixed(1) + "%)");
    assert.ok(pct <= 0.10, report[report.length - 1]);
  }
  console.log("V5-38 lanes:\\n  " + report.join("\\n  "));
});

test("V5-39 haversine, road estimate and deadhead agree", () => {
  const { win } = loadGeo();
  const g = win.tlcGeo;
  const straight = g.haversineMiles("Detroit, MI", "Nashville, TN");
  const road = g.estRoadMiles("Detroit, MI", "Nashville, TN");
  assert.ok(straight > 400 && straight < 520, "straight " + straight);
  assert.equal(road, Math.round(straight * 1.18));
  assert.equal(g.deadheadMiles("Westland, MI", "Detroit, MI"), g.estRoadMiles("Westland, MI", "Detroit, MI"));
  assert.ok(g.deadheadMiles("Westland, MI", "Detroit, MI") < 40);
  assert.equal(g.haversineMiles([42.383, -83.102], [36.171, -86.781]) > 0, true);
});

test("V5-40 every city key is a real 'City, ST' pair with a plausible US point", () => {
  const { win } = loadGeo();
  const entries = Object.keys(win.TLC_US_CITIES);
  assert.ok(entries.length >= 350, "entries " + entries.length);
  for (const [key, [lat, lon]] of Object.entries(win.TLC_US_CITIES)) {
    assert.match(key, /^[^,]+(?: [^,]+)*, [A-Z]{2}$/, key);
    assert.ok(lat >= 24 && lat <= 49.5, key + " lat " + lat);
    assert.ok(lon >= -125 && lon <= -66, key + " lon " + lon);
  }
});

// ---------- 12. copy safety -------------------------------------------
test("V5-42 every freight hub named in the brief resolves to real coordinates", () => {
  const { win } = loadGeo();
  const named = ["Detroit, MI", "Westland, MI", "Lapeer, MI", "Holland, MI", "Roseville, MI",
    "Atlanta, GA", "Nashville, TN", "Antioch, TN", "Chattanooga, TN", "Knoxville, TN",
    "Memphis, TN", "East Ridge, TN", "Lewisburg, TN", "Hebron, KY", "Louisville, KY",
    "Glasgow, KY", "Columbus, OH", "Akron, OH", "Cleveland, OH", "Cincinnati, OH",
    "Etna, OH", "Macedonia, OH", "Wadsworth, OH", "Indianapolis, IN", "Chicago, IL",
    "Bolingbrook, IL", "Laredo, TX", "Miami, FL", "Dallas, TX", "Ontario, CA", "West Point, MS"];
  for (const k of named) {
    assert.ok(win.TLC_US_CITIES[k], k + " present");
    assert.equal(Array.isArray(win.TLC_US_CITIES[k]), true, k);
  }
});

test("V5-43 the twenty-two priority freight states each carry real depth", () => {
  const { win } = loadGeo();
  const mins = { MI: 20, OH: 20, IN: 15, IL: 20, KY: 12, TN: 15, GA: 15, AL: 10, FL: 15,
    NC: 12, SC: 10, VA: 10, PA: 15, TX: 25, WI: 12, MO: 12, MS: 10, NY: 12, NJ: 12,
    CA: 20, NV: 5, AZ: 8 };
  const counts = {};
  for (const k of Object.keys(win.TLC_US_CITIES)) {
    const st = k.split(", ")[1];
    counts[st] = (counts[st] || 0) + 1;
  }
  const short = [];
  for (const [st, n] of Object.entries(mins)) if ((counts[st] || 0) < n) short.push(st + "=" + (counts[st] || 0) + "<" + n);
  assert.deepEqual(short, []);
});

test("V5-41 no new backend text claims broker status or an LLC", () => {
  const files = [
    "functions/api/posts.js", "functions/api/posts/[id]/manage.js", "functions/api/posts/[id]/event.js",
    "functions/api/carriers.js", "functions/api/admin/carriers.js",
    "functions/api/dispatch-requests.js", "functions/api/admin/dispatch-requests.js",
    "functions/lib/db.js", "functions/lib/validate.js", "public/assets/us-cities.js",
  ];
  for (const f of files) {
    const t = read(f);
    assert.equal(/LLC/.test(t), false, f + " has no LLC");
    assert.equal(/the operator (?:is|as) a broker/i.test(t), false, f + " never calls the operator a broker");
  }
});
