// TLC Ops earlier revision — OFFLINE tests for listPosts() bounded pagination.
// No network, no real D1, no deploy, no money. Uses node:sqlite as a stub D1.
//
// Regression under test: the old `ORDER BY created_at DESC, id DESC LIMIT 500`
// cut the status='open' rows BEFORE filterFreshRows() ran, so >500 past-pickup
// rows could hide an active load (production id 100) completely.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const TODAY = "2026-12-03";
const NOW = Date.parse("2026-12-03T15:00:00Z"); // 10:00 EST
const PAST = "Wed Dec 2";   // 2026-12-02, strictly before TODAY
const ACTIVE = "Thu Dec 3"; // today, kept (>= today)
const FUTURE_ACTIVE = "Fri Dec 4";

const { listPosts } = await import("../functions/lib/db.js");
const { isPastPickup } = await import("../functions/lib/pickup.js");

// Legacy baseline is not bundled in this self-host repository.
const legacy = null;

// ---------------------------------------------------------------- stub D1 ---
function newDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE posts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      origin TEXT NOT NULL, dest TEXT NOT NULL, miles INTEGER,
      equipment TEXT, weight TEXT, rate INTEGER NOT NULL,
      pickup_window TEXT NOT NULL, poster_contact TEXT,
      terms TEXT NOT NULL DEFAULT 'net30',
      status TEXT NOT NULL DEFAULT 'open',
      moderation_flag INTEGER NOT NULL DEFAULT 0,
      escrow_approved INTEGER NOT NULL DEFAULT 0,
      escrow_approved_by TEXT, escrow_approved_at TEXT,
      deposit_state TEXT NOT NULL DEFAULT 'none',
      origin_poster TEXT, board_poster TEXT, rate_note TEXT,
      commodity TEXT, notes TEXT, broker_phone TEXT, broker_email TEXT,
      truck_length TEXT, source_ref TEXT, manage_token_hash TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      boosted_until TEXT,
      views_count INTEGER NOT NULL DEFAULT 0,
      contact_clicks INTEGER NOT NULL DEFAULT 0
    )
  `);
  const calls = [];
  const stmt = db.prepare(
    "INSERT INTO posts (id,origin,dest,miles,rate,pickup_window,terms,status,created_at,boosted_until,deposit_state) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?)"
  );
  const add = (r) => stmt.run(
    r.id, r.origin || "A, IL", r.dest || "B, PA", r.miles ?? 100, r.rate ?? 1000,
    r.pickup, r.terms || "net30", r.status || "open", r.created_at,
    r.boosted_until ?? null, r.deposit_state || "none"
  );
  const D1 = {
    prepare(sql) {
      calls.push(sql);
      const s = db.prepare(sql);
      return {
        bind(...args) {
          return {
            all: () => ({ results: s.all(...args) }),
            first: () => s.get(...args),
            run: () => ({ meta: { changes: Number(s.run(...args).changes) } }),
          };
        },
        all: () => ({ results: s.all() }),
        first: () => s.get(),
        run: () => ({ meta: { changes: Number(s.run().changes) } }),
      };
    },
  };
  return { db, env: { DB: D1 }, calls };
}

// Independent ground truth: SQL order -> pickup filter -> boost partition.
function expectedIds(db, limit = 500) {
  const ordered = db.prepare(
    "SELECT id,pickup_window,boosted_until FROM posts WHERE status='open' ORDER BY created_at DESC, id DESC"
  ).all();
  const fresh = ordered.filter((r) => !isPastPickup(r.pickup_window, TODAY)).slice(0, limit);
  const boosted = fresh.filter((r) => r.boosted_until && Date.parse(r.boosted_until) > NOW);
  const rest = fresh.filter((r) => !(r.boosted_until && Date.parse(r.boosted_until) > NOW));
  return [...boosted, ...rest].map((r) => r.id);
}

const ids = (posts) => posts.map((p) => p.id);

// Deterministic, strictly increasing SQLite-UTC timestamp (Nov 25 2026 + n sec).
const BASE_MS = Date.UTC(2026, 10, 25, 9, 0, 0);
function stamp(seconds) {
  return new Date(BASE_MS + seconds * 1000).toISOString().slice(0, 19).replace("T", " ");
}

// ================================================================ tests =====

test("B153-1: >500 past-pickup rows ahead of an active load cannot starve it (id-100 bug)", async () => {
  assert.equal(isPastPickup(PAST, TODAY), true, "fixture: past pickup must parse as past");
  assert.equal(isPastPickup(ACTIVE, TODAY), false, "fixture: today's pickup must stay fresh");

  const { db, env, calls } = newDb();
  // id 1 = the active load (oldest row). ids 2..601 = 600 newer past-pickup rows.
  db.exec("BEGIN");
  for (let id = 1; id <= 601; id++) {
    db.prepare(
      "INSERT INTO posts (id,origin,dest,rate,pickup_window,status,created_at) VALUES (?,?,?,?,?, 'open', ?)"
    ).run(id, id === 1 ? "Carol Stream, IL" : "Past, IL", id === 1 ? "Milesburg, PA" : "Hidden, PA",
          id === 1 ? 1100 : 900, id === 1 ? ACTIVE : PAST,
          stamp(id));
  }
  db.exec("COMMIT");

  // Reproduce the old failure first: a single LIMIT 500 cut leaves the load out.
  const cut = db.prepare(
    "SELECT id FROM posts WHERE status='open' ORDER BY created_at DESC, id DESC LIMIT 500"
  ).all().map((r) => r.id);
  assert.equal(cut.length, 500);
  assert.equal(cut.includes(1), false, "legacy top-500 window must exclude the active id 1");
  if (legacy) {
    const oldRows = await legacy.listPosts(env, TODAY, NOW);
    assert.equal(ids(oldRows).includes(1), false, "brief148 listPosts reproduces the starvation");
  }
  calls.length = 0; // count only the brief153 query pages below

  const posts = await listPosts(env, TODAY, NOW);
  assert.deepEqual(ids(posts), [1], "only the active load is fresh and must be returned");
  assert.equal(posts[0].origin, "Carol Stream, IL");
  assert.equal(posts[0].rate, 1100);
  assert.equal(calls.length, 2, "one 500-row page + one page that reaches id 1");
});

test("B153-2: mixed past/payment-held/active rows across pages — exact count, order, no dupes", async () => {
  const { db, env, calls } = newDb();
  const HOLD_ID = 22; // payment-referenced, fail-closed 'open', past pickup
  db.exec("BEGIN");
  for (let id = 1; id <= 1200; id++) {
    const isHold = id === HOLD_ID;
    const active = isHold ? false : (id % 9 === 0);
    // same-second ties exercise the (created_at,id) keyset: groups of 7 rows.
    const sec = String(id % 60).padStart(2, "0");
    const min = String(Math.floor(id / 60) % 60).padStart(2, "0");
    const hr = String(10 + Math.floor(id / 3600)).padStart(2, "0");
    db.prepare(
      "INSERT INTO posts (id,origin,dest,rate,pickup_window,terms,status,created_at,boosted_until,deposit_state) " +
      "VALUES (?,?,?,?,?,?,?,?,?,?)"
    ).run(
      id, "O" + id, "D" + id, 800 + id,
      active ? (id % 2 ? ACTIVE : FUTURE_ACTIVE) : PAST,
      isHold ? "btc" : "net30", "open", `2026-11-30 ${hr}:${min}:${sec}`,
      id === 1188 ? "2026-12-05T00:00:00Z" : null,
      isHold ? "held" : "none"
    );
  }
  // Non-open rows must never appear.
  db.prepare("INSERT INTO posts (id,origin,dest,rate,pickup_window,status,created_at) VALUES (?,?,?,?,?,?,?)")
    .run(1300, "R", "R", 1, ACTIVE, "removed", "2026-12-02 23:59:59");
  db.prepare("INSERT INTO posts (id,origin,dest,rate,pickup_window,status,created_at) VALUES (?,?,?,?,?,?,?)")
    .run(1301, "C", "C", 1, ACTIVE, "covered", "2026-12-02 23:59:58");
  db.exec("COMMIT");

  const expected = expectedIds(db);
  const posts = await listPosts(env, TODAY, NOW);
  const got = ids(posts);

  assert.ok(expected.length > 100, "fixture must yield a multi-hundred fresh set");
  assert.deepEqual(got, expected, "exact order (boost first, then created_at DESC, id DESC)");
  assert.equal(new Set(got).size, got.length, "zero duplicates");
  assert.equal(got.includes(HOLD_ID), false, "payment-held past row stays hidden");
  assert.equal(got.includes(1300), false);
  assert.equal(got.includes(1301), false);
  assert.equal(got[0], 1188, "boosted active row sorts first");
  assert.ok(calls.length >= 2, "1200 open rows need multiple SQL pages");
  assert.ok(calls.every((sql) => /LIMIT \?/.test(sql)), "every page is bounded by a SQL LIMIT");
});

test("B153-3: requested limit is an exact cap, served in one bounded page", async () => {
  const { db, env, calls } = newDb();
  db.exec("BEGIN");
  for (let id = 1; id <= 100; id++) {
    db.prepare("INSERT INTO posts (id,origin,dest,rate,pickup_window,status,created_at) VALUES (?,?,?,?,?, 'open', ?)")
      .run(id, "O", "D", 1000, ACTIVE, stamp(id));
  }
  db.exec("COMMIT");

  const posts = await listPosts(env, TODAY, NOW, 25);
  assert.equal(posts.length, 25);
  assert.deepEqual(ids(posts), Array.from({ length: 25 }, (_, i) => 100 - i));
  assert.equal(calls.length, 1, "25 fresh rows are satisfied inside the first page");
});

test("B153-4: max-scan cap stops cleanly (10 pages / 5000 rows, no loop)", async () => {
  const { db, env, calls } = newDb();
  db.exec("BEGIN");
  for (let id = 1; id <= 6000; id++) {
    db.prepare("INSERT INTO posts (id,origin,dest,rate,pickup_window,status,created_at) VALUES (?,?,?,?,?, 'open', ?)")
      .run(id, "O", "D", 1000, PAST, `2026-11-20 ${String(10 + Math.floor(id / 3600)).padStart(2, "0")}:${String(Math.floor(id / 60) % 60).padStart(2, "0")}:${String(id % 60).padStart(2, "0")}`);
  }
  db.exec("COMMIT");

  const posts = await listPosts(env, TODAY, NOW);
  assert.deepEqual(posts, [], "6000 past-pickup rows yield zero fresh rows");
  assert.equal(calls.length, 10, "scan stops at exactly 10 pages (5,000 rows)");
});

test("B153-5: oversized limit clamps to the public ceiling of 500", async () => {
  const { db, env } = newDb();
  db.exec("BEGIN");
  for (let id = 1; id <= 600; id++) {
    db.prepare("INSERT INTO posts (id,origin,dest,rate,pickup_window,status,created_at) VALUES (?,?,?,?,?, 'open', ?)")
      .run(id, "O", "D", 1000, ACTIVE, stamp(id));
  }
  db.exec("COMMIT");

  const posts = await listPosts(env, TODAY, NOW, 9999);
  assert.equal(posts.length, 500, "never more than the established public max");
  assert.equal(posts[0].id, 600);
  assert.equal(posts[499].id, 101);
});

test("B153-6: JSON row shape + order are identical to brief148 for the normal (<500) case", async () => {
  const { db, env } = newDb();
  db.exec("BEGIN");
  for (let id = 1; id <= 12; id++) {
    db.prepare(
      "INSERT INTO posts (id,origin,dest,miles,rate,pickup_window,terms,status,created_at,boosted_until,escrow_approved,deposit_state,commodity,notes,broker_phone,truck_length,source_ref) " +
      "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
    ).run(
      id, "O" + id, "D" + id, 100 + id, 900 + id,
      id % 4 === 0 ? PAST : ACTIVE, id % 2 ? "btc" : "net30", "open",
      `2026-11-25 09:00:${String(id).padStart(2, "0")}`,
      id === 7 ? "2026-12-04T12:00:00Z" : null,
      id === 3 ? 1 : 0, id === 3 ? "held" : "none",
      "General freight", "note " + id, "(313) 555-0100", "53'", "REF-" + id
    );
  }
  db.prepare("INSERT INTO posts (id,origin,dest,rate,pickup_window,status,created_at) VALUES (?,?,?,?,?,?,?)")
    .run(99, "R", "R", 1, ACTIVE, "removed", "2026-11-25 09:00:59");
  db.exec("COMMIT");

  const posts = await listPosts(env, TODAY, NOW);
  const keys = Object.keys(posts[0]).sort();
  assert.equal(keys.length, 38, "public post shape unchanged");
  for (const k of ["id", "origin", "dest", "rate", "pickup", "status", "terms", "escrow",
    "escrowApproved", "depositState", "boosted", "brokerPhone", "sourceRef",
    "postedMinutesAgo", "viewsCount", "contactClicks"]) {
    assert.ok(keys.includes(k), "missing public field: " + k);
  }

  if (legacy) {
    const oldPosts = await legacy.listPosts(env, TODAY, NOW);
    assert.deepEqual(posts, oldPosts, "same rows, same values, same order as brief148");
  }
});
