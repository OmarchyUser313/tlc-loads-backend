// TLC Ops earlier revision — OFFLINE checks of the SHIPPED server path.
// No network, no real D1, no deploy, no money. Uses node:sqlite as a stub D1.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const RealDate = Date;
const FIXED = "2026-11-23T15:00:00Z"; // 10:00 EST Nov 23
class FakeDate extends RealDate {
  constructor(...args) { if (args.length === 0) super(FIXED); else super(...args); }
  static now() { return new RealDate(FIXED).getTime(); }
}
globalThis.Date = FakeDate;

function newDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, origin TEXT, dest TEXT,
      miles INT, equipment TEXT, weight TEXT, rate INT, pickup_window TEXT,
      poster_contact TEXT, terms TEXT DEFAULT 'net30', status TEXT DEFAULT 'open',
      moderation_flag INT DEFAULT 0, escrow_approved INT DEFAULT 0, deposit_state TEXT DEFAULT 'none',
      origin_poster TEXT, board_poster TEXT, rate_note TEXT, created_at TEXT DEFAULT (datetime('now')),
      boosted_until TEXT);
    CREATE TABLE btc_payments (id TEXT PRIMARY KEY, load_id INT, provider TEXT, amount_sats INT,
      invoice TEXT, hash TEXT, address TEXT, status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')), settled_at TEXT, txid TEXT, raw TEXT, kind TEXT);
    CREATE TABLE rate_limits (ip TEXT, bucket INT, count INT DEFAULT 0, PRIMARY KEY(ip,bucket));
    CREATE TABLE ad_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, placement TEXT, company TEXT,
      category TEXT, email TEXT, amount_usd INT, invoice_id TEXT, status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')), paid_at TEXT);
    CREATE TABLE auto_release_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, audit_id INT,
      line TEXT, delivered INT DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
  `);
  const D1 = {
    prepare(sql) {
      const st = db.prepare(sql);
      return {
        bind(...args) {
          return {
            run: () => { const r = st.run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
            get: () => st.get(...args),
            first: () => st.get(...args),
            all: () => ({ results: st.all(...args) }),
          };
        },
        run: () => { const r = st.run(); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
        first: () => st.get(),
        all: () => ({ results: st.all() }),
      };
    },
  };
  return { D1, db };
}

let invCounter = 0;
const statusByInvoice = new Map();
const lastBtcpayBody = [];
function stubFetch(url, opts = {}) {
  const u = String(url);
  if (u.includes("siteverify")) return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
  if (u.includes("/invoices") && (opts.method || "").toUpperCase() === "POST") {
    const body = JSON.parse(opts.body || "{}");
    lastBtcpayBody.push(body);
    const id = "inv-b32-" + (++invCounter);
    statusByInvoice.set(id, "New");
    return Promise.resolve({ ok: true, json: async () => ({ id, checkoutLink: "https://btcpay.example/i/" + id, status: "New" }) });
  }
  if (u.includes("/invoices/")) {
    const id = decodeURIComponent(u.split("/invoices/")[1].split("?")[0]);
    const st = statusByInvoice.get(id) || "New";
    return Promise.resolve({ ok: true, json: async () => ({ id, status: st === "InvoiceSettled" ? "InvoiceSettled" : "New", settled: st === "InvoiceSettled" }) });
  }
  return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
}
globalThis.fetch = stubFetch;

const baseEnv = (db, extra = {}) => Object.assign({
  DB: db,
  BTCPAY_URL: "https://btcpay.example", BTCPAY_STORE_ID: "store", BTCPAY_API_KEY: "test-key",
  BTC_PROVIDER: "btcpay",
}, extra);

const { onRequestPost: boostRoute, DEFAULT_BOOST_PRICE_SATS } = await import("../functions/api/posts/[id]/boost.js");
const { boostHours, DEFAULT_BOOST_HOURS } = await import("../functions/lib/boost.js");
const { applyBoostOnPaid } = await import("../functions/lib/boost.js");
const { listPosts } = await import("../functions/lib/db.js");
const { onRequestGet: statusGet } = await import("../functions/api/btc/status/[id].js");

function addLoad(db, id, until = null, pickup = "Nov 26") {
  db.prepare("INSERT INTO posts (id,origin,dest,miles,rate,pickup_window,terms,created_at,boosted_until) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, "A", "B", 100, 500, pickup, "net30", "2026-11-22 12:00:00", until);
}

test("B32-1: code default price is 5000 sats, one SATS invoice, no rail forced at creation", async () => {
  const { D1, db } = newDb();
  addLoad(db, 5);
  assert.equal(DEFAULT_BOOST_PRICE_SATS, 5000);
  lastBtcpayBody.length = 0;
  const j = await (await boostRoute({ env: baseEnv(D1), params: { id: "5" } })).json();
  assert.equal(j.amountSats, 5000);
  assert.equal(j.testPrice, true);
  // Exactly one BTCPay invoice, denominated in SATS at 5000. No payment-method restriction is sent.
  assert.equal(lastBtcpayBody.length, 1);
  assert.equal(lastBtcpayBody[0].currency, "SATS");
  assert.equal(lastBtcpayBody[0].amount, "5000");
  assert.equal(Object.keys(lastBtcpayBody[0].metadata || {}).join(","), "orderId");
  // Ledger row records a boost; rail stored as metadata label only, not a checkout restriction.
  const row = db.prepare("SELECT load_id,kind,amount_sats,raw FROM btc_payments").get();
  assert.deepEqual([row.load_id, row.kind, row.amount_sats], [5, "boost", 5000]);
  assert.equal(JSON.parse(row.raw).boost, true);
  db.close();
});

test("B32-2: env BOOST_PRICE_SATS still overrides the 5000 default", async () => {
  const { D1, db } = newDb();
  addLoad(db, 6);
  const j = await (await boostRoute({ env: baseEnv(D1, { BOOST_PRICE_SATS: 7777 }), params: { id: "6" } })).json();
  assert.equal(j.amountSats, 7777);
  assert.equal(j.testPrice, false);
  assert.equal(lastBtcpayBody[lastBtcpayBody.length - 1].amount, "7777");
  db.close();
});

test("B32-3: code default length is 24 hours; env BOOST_HOURS overrides", async () => {
  assert.equal(DEFAULT_BOOST_HOURS, 24);
  assert.equal(boostHours({}), 24);
  assert.equal(boostHours({ BOOST_HOURS: "48" }), 48);
  assert.equal(boostHours({ BOOST_HOURS: "0" }), 24); // invalid -> default
});

test("B32-4: paid boost sets a 24h window, and the load stops being boosted after 24h", async () => {
  const { D1, db } = newDb();
  addLoad(db, 7);
  const env = baseEnv(D1); // no BOOST_HOURS -> 24h default
  const j = await (await boostRoute({ env, params: { id: "7" } })).json();
  assert.equal(j.amountSats, 5000);
  statusByInvoice.set(j.id, "InvoiceSettled");
  const sr = await statusGet({ env, params: { id: j.id } });
  assert.equal(sr.status, 200);
  assert.equal((await sr.json()).status, "paid");
  const until = db.prepare("SELECT boosted_until FROM posts WHERE id=7").get().boosted_until;
  assert.equal(until, "2026-11-24T15:00:00.000Z"); // exactly +24h

  const t0 = RealDate.parse(FIXED);
  const today = "2026-11-23";
  assert.equal((await listPosts({ DB: D1 }, today, t0)).find((p) => p.id === 7).boosted, true);
  assert.equal((await listPosts({ DB: D1 }, today, t0 + 24 * 3600 * 1000 - 1)).find((p) => p.id === 7).boosted, true);
  assert.equal((await listPosts({ DB: D1 }, today, t0 + 24 * 3600 * 1000)).find((p) => p.id === 7).boosted, false);
  db.close();
});

test("B32-5: ordering unchanged from earlier revision — boosted first, stable inside each group", async () => {
  const { D1, db } = newDb();
  addLoad(db, 1); addLoad(db, 2, "2026-11-24T15:00:00.000Z");
  addLoad(db, 3, "2026-11-20T15:00:00.000Z"); addLoad(db, 4);
  const env = { DB: D1 };
  const t0 = RealDate.parse(FIXED);
  const today = "2026-11-23";
  let rows = await listPosts(env, today, t0);
  assert.deepEqual(rows.map((p) => p.id), [2, 4, 3, 1]);
  assert.deepEqual(rows.map((p) => p.boosted), [true, false, false, false]);
  rows = await listPosts(env, today, t0 + 2 * 24 * 3600 * 1000); // all windows expired
  assert.deepEqual(rows.map((p) => p.id), [4, 3, 2, 1]);
  assert.equal(rows.some((p) => p.boosted), false);
  db.close();
});

test("B32-6: applyBoostOnPaid is a no-op for non-boost rows and for unpaid statuses", async () => {
  const { D1, db } = newDb();
  addLoad(db, 8);
  db.prepare("INSERT INTO btc_payments (id,load_id,provider,amount_sats,status,kind) VALUES ('p8',8,'btcpay',5000,'pending','boost')").run();
  const no1 = await applyBoostOnPaid({ DB: D1 }, { invoiceId: "p8", status: "pending" });
  assert.equal(no1.updated, false);
  const no2 = await applyBoostOnPaid({ DB: D1 }, { invoiceId: "p8", status: "paid" });
  assert.equal(no2.updated, true);
  assert.equal(no2.boostedUntil, "2026-11-24T15:00:00.000Z");
  db.close();
});
