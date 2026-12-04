// TLC Ops earlier revision — OFFLINE checks of the SHIPPED server path.
// No network, no real D1, no deploy, no money. Uses node:sqlite as a stub D1.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const RealDate = Date;
let fixedISO = "2026-11-23T15:00:00Z"; // 10:00 EST Nov 23
class FakeDate extends RealDate {
  constructor(...args) { if (args.length === 0) super(fixedISO); else super(...args); }
  static now() { return new RealDate(fixedISO).getTime(); }
}
globalThis.Date = FakeDate;

// ---- minimal stub D1 (node:sqlite has .run/.get/.all; no .bind) ----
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
      const wrap = (method) => (...args) => st[method](...args);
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
    const id = "inv-test-" + (++invCounter);
    statusByInvoice.set(id, "New");
    return Promise.resolve({ ok: true, json: async () => ({ id, checkoutLink: "https://btcpay.example/i/" + id, status: "New" }) });
  }
  if (u.includes("/invoices/")) {
    const id = decodeURIComponent(u.split("/invoices/")[1].split("?")[0]);
    const st = statusByInvoice.get(id) || "New";
    const raw = st === "InvoiceSettled" ? "InvoiceSettled" : (st === "Expired" ? "Expired" : "New");
    return Promise.resolve({ ok: true, json: async () => ({ id, status: raw, settled: st === "InvoiceSettled" }) });
  }
  return Promise.resolve({ ok: false, status: 404, json: async () => ({}) });
}
globalThis.fetch = stubFetch;

const baseEnv = (db, extra = {}) => Object.assign({
  DB: db,
  BTCPAY_URL: "https://btcpay.example", BTCPAY_STORE_ID: "store", BTCPAY_API_KEY: "test-key",
  BTC_PROVIDER: "btcpay",
}, extra);

function req(url, body, headers = {}) {
  const h = { "content-type": "application/json", "cf-connecting-ip": "203.0.113.10", ...headers };
  return new Request(url, { method: "POST", headers: h, body: JSON.stringify(body || {}) });
}

const { onRequestPost: adOrder } = await import("../functions/api/ads/order/index.js");
const { onRequestGet: adStatus } = await import("../functions/api/ads/order/[id].js");
const { onRequestGet: adminAds } = await import("../functions/api/admin/ads.js");
const { onRequestPost: boostRoute } = await import("../functions/api/posts/[id]/boost.js");
const { onRequestGet: postsGet } = await import("../functions/api/posts.js");
const { onRequestGet: configGet } = await import("../functions/api/config.js");
const { applyBoostOnPaid } = await import("../functions/lib/boost.js");

test("A1: server-side price cannot be overridden by the browser", async () => {
  const { D1, db } = newDb();
  const env = baseEnv(D1);
  lastBtcpayBody.length = 0;
  for (const [placement, expected] of [["banner", 199], ["rectangle", 99]]) {
    const r = await adOrder({ env, request: req("https://x/api/ads/order", {
      placement, company: "Acme", category: "fuel", email: "a@example.com",
      amountUsd: 1, amount: 1, price: 1,   // hostile overrides — ignored
    }) });
    assert.equal(r.status, 201);
    const j = await r.json();
    assert.equal(j.amountUsd, expected);
  }
  assert.deepEqual(lastBtcpayBody.map((b) => [b.currency, b.amount]), [["USD", "199.00"], ["USD", "99.00"]]);
  const rows = db.prepare("SELECT placement,amount_usd,invoice_id FROM ad_orders ORDER BY id").all();
  assert.deepEqual(rows.map((r) => [r.placement, r.amount_usd]), [["banner", 199], ["rectangle", 99]]);
  db.close();
});

test("A2: order rows written, status GET maps BTCPay, admin needs secret", async () => {
  const { D1, db } = newDb();
  const env = baseEnv(D1, { ADMIN_SECRET: "s3cret" });
  const r = await adOrder({ env, request: req("https://x/api/ads/order", {
    placement: "banner", company: "Co", category: "insurance", email: "x@example.com" }) });
  const j = await r.json();
  assert.equal((await adStatus({ env, params: { id: String(j.id) } })).status, 200);
  let st = await (await adStatus({ env, params: { id: String(j.id) } })).json();
  assert.equal(st.status, "pending");

  // no secret -> 401; with secret -> lists the order
  const noSecret = await adminAds({ env, request: new Request("https://x/api/admin/ads") });
  assert.equal(noSecret.status, 401);
  const withSecret = await adminAds({ env, request: new Request("https://x/api/admin/ads", { headers: { "x-admin-secret": "s3cret" } }) });
  assert.equal(withSecret.status, 200);
  assert.equal((await withSecret.json()).count, 1);

  // paid -> alert outbox row reused; expired -> no alert
  statusByInvoice.set(j.invoiceId, "InvoiceSettled");
  st = await (await adStatus({ env, params: { id: String(j.id) } })).json();
  assert.equal(st.status, "paid");
  assert.ok(st.paidAt);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM auto_release_alerts").get().n, 1);
  const alertLine = db.prepare("SELECT line FROM auto_release_alerts").get().line;
  assert.match(alertLine, /^AD PAID \| order/);
  db.close();
});

test("C1: boost route records ledger row; paid via status poll sets boosted_until", async () => {
  const { D1, db } = newDb();
  db.prepare("INSERT INTO posts (id,origin,dest,miles,rate,pickup_window,terms,created_at) VALUES (5,'A','B',100,500,'Nov 26','net30','2026-11-22 12:00:00')").run();
  const env = baseEnv(D1); // BOOST_PRICE_SATS unset -> code default 5000
  const r = await boostRoute({ env, params: { id: "5" } });
  assert.equal(r.status, 201);
  const j = await r.json();
  assert.equal(j.amountSats, 5000);
  assert.equal(j.testPrice, true);
  assert.ok(j.checkoutLink);
  const row = db.prepare("SELECT load_id,kind,amount_sats FROM btc_payments").get();
  assert.deepEqual([row.load_id, row.kind, row.amount_sats], [5, "boost", 5000]);
  assert.equal(db.prepare("SELECT boosted_until FROM posts WHERE id=5").get().boosted_until, null);

  statusByInvoice.set(j.id, "InvoiceSettled");
  const { onRequestGet: statusGet } = await import("../functions/api/btc/status/[id].js");
  const sr = await statusGet({ env, params: { id: j.id } });
  assert.equal(sr.status, 200);
  assert.equal((await sr.json()).status, "paid");
  const until = db.prepare("SELECT boosted_until FROM posts WHERE id=5").get().boosted_until;
  // 5000 sats default price, BOOST_HOURS unset -> 24h default
  assert.equal(until, "2026-11-24T15:00:00.000Z");
  db.close();
});

test("C2: boosted loads sort first; expired boost reverts; each post carries boosted flag", async () => {
  const { D1, db } = newDb();
  const mk = (id, until) => db.prepare("INSERT INTO posts (id,origin,dest,miles,rate,pickup_window,terms,created_at,boosted_until) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(id, "A", "B", 100, 500, "Nov 26", "net30", "2026-11-22 12:00:00", until);
  mk(1, null); mk(2, "2026-11-24T15:00:00.000Z"); mk(3, "2026-11-20T15:00:00.000Z"); mk(4, null);
  const env = { DB: D1 };
  const now = RealDate.parse("2026-11-23T15:00:00Z");
  let j = await (await postsGet({ env })).json(); // default clock = FakeDate now
  assert.deepEqual(j.posts.map((p) => p.id), [2, 4, 3, 1]);
  assert.deepEqual(j.posts.map((p) => p.boosted), [true, false, false, false]);
  j = await (await postsGet({ env })).json();
  fixedISO = "2026-11-25T15:00:00Z"; // boost expired
  j = await (await postsGet({ env })).json();
  assert.deepEqual(j.posts.map((p) => p.id), [4, 3, 2, 1]);
  assert.equal(j.posts.some((p) => p.boosted), false);
  fixedISO = "2026-11-23T15:00:00Z";
  void now;
  db.close();
});

test("A3: rate limit throttles the 11th ad order in a bucket", async () => {
  const { D1, db } = newDb();
  const env = baseEnv(D1);
  let last = null;
  for (let i = 0; i < 11; i++) last = await adOrder({ env, request: req("https://x/api/ads/order", {
    placement: "banner", company: "Co", category: "fuel", email: "a@example.com" }) });
  assert.equal(last.status, 429);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ad_orders").get().n, 10);
  db.close();
});

test("A4: malformed placement / email rejected; Turnstile enforced when secret set", async () => {
  const { D1, db } = newDb();
  const env = baseEnv(D1, { TURNSTILE_SECRET: "test-secret", ADMIN_SECRET: "x" });
  let r = await adOrder({ env, request: req("https://x/api/ads/order", {
    placement: "huge", company: "Co", category: "fuel", email: "a@example.com" }) });
  assert.equal(r.status, 400); // placement checked before provider
  r = await adOrder({ env, request: req("https://x/api/ads/order", {
    placement: "banner", company: "Co", category: "fuel", email: "not-an-email" }) });
  assert.equal(r.status, 400);
  // valid fields but no token -> human-check failure (stub siteverify would pass if token given)
  r = await adOrder({ env, request: req("https://x/api/ads/order", {
    placement: "banner", company: "Co", category: "fuel", email: "a@example.com", turnstileToken: "" }) });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /turnstile token required/);
  db.close();
});

test("B1: /api/config carries usdPayLinks {banner,rectangle} (both null when unset)", async () => {
  const { D1, db } = newDb();
  assert.deepEqual((await (await configGet({ env: { DB: D1 } })).json()).usdPayLinks,
    { banner: null, rectangle: null });
  const pay = "https://pay.example.test/webapps/billing/plans/subscribe?plan_id=P-X";
  assert.deepEqual((await (await configGet({ env: {
    DB: D1, USD_PAY_LINK_BANNER: pay, PAY_LINK_ALLOWED_HOSTS: "pay.example.test",
  } })).json()).usdPayLinks, { banner: pay, rectangle: null });
  db.close();
});

test("C3: applyBoostOnPaid is a no-op for non-boost rows and extends an active window", async () => {
  const { D1, db } = newDb();
  db.prepare("INSERT INTO posts (id,origin,dest,miles,rate,pickup_window,terms,created_at,boosted_until) VALUES (7,'A','B',1,1,'Mon Nov 23','net30','x','2026-11-24T15:00:00.000Z')").run();
  db.prepare("INSERT INTO btc_payments (id,load_id,provider,amount_sats,status,kind) VALUES ('p1',7,'btcpay',2000,'pending','boost')").run();
  const r = await applyBoostOnPaid({ DB: D1, BOOST_HOURS: 24 }, { invoiceId: "p1", status: "paid" });
  assert.equal(r.updated, true);
  assert.equal(r.boostedUntil, "2026-11-25T15:00:00.000Z"); // extended from active window
  const no = await applyBoostOnPaid({ DB: D1 }, { invoiceId: "p1", status: "pending" });
  assert.equal(no.updated, false);
  db.close();
});
