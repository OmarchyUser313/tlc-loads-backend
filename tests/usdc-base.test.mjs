// TLC Ops earlier revision — OFFLINE USDC watcher checks. Stubbed RPC, stub D1.
// No network, no wallet, no signing, no money. node:sqlite stands in for D1.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const ADDR = "0x1111111111111111111111111111111111111111";
const CONTRACT = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PRIMARY = "https://primary.example/rpc";
const PUB = "https://public.example/rpc";
// earlier revision: a keyed primary is now mandatory for a paid quote.
const env = { USDC_BASE_ADDRESS: ADDR, DB: null, BASE_RPC_URL_PRIMARY: PRIMARY, BASE_RPC_URLS: PUB };

function newDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, origin TEXT, dest TEXT,
      miles INT, rate INT, pickup_window TEXT, terms TEXT DEFAULT 'net30', status TEXT DEFAULT 'open',
      boosted_until TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE btc_payments (id TEXT PRIMARY KEY, load_id INT, provider TEXT, amount_sats INT,
      invoice TEXT, hash TEXT, address TEXT, status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')), settled_at TEXT, txid TEXT, raw TEXT, kind TEXT);
    CREATE TABLE rate_limits (ip TEXT, bucket INT, count INT DEFAULT 0, PRIMARY KEY(ip,bucket));
    CREATE TABLE ad_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, placement TEXT, company TEXT,
      category TEXT, email TEXT, amount_usd INT, invoice_id TEXT, status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')), paid_at TEXT);
    CREATE TABLE auto_release_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, audit_id INT,
      line TEXT, delivered INT DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE usdc_quotes (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL,
      ref_id TEXT NOT NULL, usd TEXT NOT NULL, amount_units INTEGER NOT NULL, start_block INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', tx_hash TEXT, log_index INT, sources TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), paid_at TEXT, UNIQUE(tx_hash, log_index));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_usdc_quotes_pending_amount
      ON usdc_quotes(amount_units) WHERE status='pending';
    CREATE TABLE usdc_unmatched_transfers (id INTEGER PRIMARY KEY AUTOINCREMENT,
      tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, block_number INTEGER NOT NULL,
      amount_units TEXT NOT NULL, seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(tx_hash, log_index));
  `);
  const D1 = {
    prepare(sql) {
      const st = db.prepare(sql);
      return {
        bind(...args) { return {
          run: () => { const r = st.run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
          first: () => st.get(...args), all: () => ({ results: st.all(...args) }),
        }; },
        run: () => { const r = st.run(); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
        first: () => st.get(), all: () => ({ results: st.all() }),
      };
    },
  };
  return { D1, db };
}

function amountWord(n) { return "0x" + BigInt(n).toString(16).padStart(64, "0"); }
function mkLog(amountUnits, opts = {}) {
  return {
    address: opts.address || CONTRACT,
    data: amountWord(amountUnits),
    topics: ["0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
      "0x" + "0".repeat(64), "0x" + "0".repeat(24) + ADDR.slice(2)],
    transactionHash: opts.tx || "0x TX-DEFAULT",
    logIndex: "0x" + (opts.logIndex || 3).toString(16),
    blockNumber: "0x" + (opts.block || 190).toString(16),
  };
}
function rpcFetch(o = {}) {
  const chainId = o.chainId || "0x2105";
  const logs = o.logs || [];
  const blockNumber = o.blockNumber || 200;
  return async function (url, opts = {}) {
    const u = String(url);
    if (u.includes("siteverify")) return { ok: true, json: async () => ({ success: true }) };
    if (u.includes("/invoices") && (opts.method || "").toUpperCase() === "POST")
      return { ok: true, json: async () => ({ id: "inv-t34", checkoutLink: "https://btcpay.example/i/inv-t34", status: "New" }) };
    if (u.includes("/invoices/")) return { ok: true, json: async () => ({ id: "inv-t34", status: "New" }) };
    if (o.fail) throw new Error("network down");
    let body = {}; try { body = JSON.parse(opts.body || "{}"); } catch (e) { body = {}; }
    let result = null;
    if (body.method === "eth_chainId") result = chainId;
    else if (body.method === "eth_blockNumber") result = "0x" + blockNumber.toString(16);
    else if (body.method === "eth_getLogs") result = logs;
    else if (body.method === "eth_getTransactionReceipt")
      result = o.noReceipt ? null : { status: "0x1", logs: (o.receiptLogs || logs) };
    return { ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
  };
}

const base = await import("../functions/lib/usdc/base.js");
const { settleUsdcQuote } = await import("../functions/lib/usdc/activate.js");
const { onRequestGet: configGet } = await import("../functions/api/config.js");
const { onRequestGet: statusGet } = await import("../functions/api/usdc/status/[id].js");
const { onRequestGet: adminGet } = await import("../functions/api/admin/usdc.js");
const { onRequestPost: adOrderPost } = await import("../functions/api/ads/order/index.js");
const { onRequestPost: boostPost } = await import("../functions/api/posts/[id]/boost.js");

const AMT = 199000123n;
function quote(over = {}) {
  return {
    id: 1, kind: "ad", ref_id: "1", usd: "199", amount_units: String(AMT),
    start_block: 100, status: "pending", created_at: new Date().toISOString(), ...over,
  };
}
function sightFromLog(l) {
  return {
    txHash: l.transactionHash, logIndex: Number(BigInt(l.logIndex || "0x0")),
    blockNumber: Number(BigInt(l.blockNumber || "0x0")),
    amountUnits: BigInt("0x" + String(l.data || "0x0").slice(2, 66)).toString(),
  };
}
// earlier revision: a paid quote now needs the keyed primary PLUS a second source.
// Keep the original payment assertions testing the same thing by presenting
// the stubbed log as both a primary hit and a watcher sighting.
function deps(o = {}) {
  const d = Object.assign({ fetch: rpcFetch(o), confirmations: 5, latestBlock: 200,
    primaryBlock: 200, rpcUrls: [PRIMARY, PUB] }, o);
  if (!("watcherSightings" in d) && Array.isArray(o.logs) && o.logs.length)
    d.watcherSightings = o.logs.map(sightFromLog);
  return d;
}

test("B34-1 exact match pays; amountUnits is an integer string, not a float", async () => {
  const r = await base.checkPaid(env, quote(), deps({ logs: [mkLog(AMT)] }));
  assert.equal(r.status, "paid");
  assert.equal(r.txHash, "0x TX-DEFAULT");
  assert.equal(r.matchUnits || r.matchedUnits, String(AMT));
  assert.equal(r.confirmations, 11);
  assert.match(String(AMT), /^[0-9]+$/);
});
test("B34-2 one unit SHORT does not pay", async () => {
  const r = await base.checkPaid(env, quote(), deps({ logs: [mkLog(AMT - 1n)] }));
  assert.equal(r.status, "pending");
});
test("B34-3 one unit OVER does not pay", async () => {
  const r = await base.checkPaid(env, quote(), deps({ logs: [mkLog(AMT + 1n)] }));
  assert.equal(r.status, "pending");
});
test("B34-4 wrong contract address in the log does not pay", async () => {
  const r = await base.checkPaid(env, quote(), deps({ logs: [mkLog(AMT, { address: "0x000000000000000000000000000000000000dead" })] }));
  assert.equal(r.status, "pending");
});
test("B34-5 wrong chain id does not pay (never trusted)", async () => {
  const r = await base.checkPaid(env, quote(), deps({ chainId: "0x1", logs: [mkLog(AMT)] }));
  assert.equal(r.status, "pending");
  assert.match(r.note, /RPC unavailable|wrong chain id/);
});
test("B34-6 RPC failure gives pending, never paid", async () => {
  const r = await base.checkPaid(env, quote(), deps({ fail: true, logs: [mkLog(AMT)] }));
  assert.equal(r.status, "pending");
});
test("B34-7 confirmations gate: seen but under-confirmed stays pending", async () => {
  const r = await base.checkPaid(env, quote(), deps({ logs: [mkLog(AMT, { block: 199 })], confirmations: 30 }));
  assert.equal(r.status, "pending");
  assert.match(r.note, /awaiting confirmations/);
});
test("B34-8 expired quote is NEVER auto-marked paid", async () => {
  const old = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
  const r = await base.checkPaid(env, quote({ created_at: old }), deps({ logs: [mkLog(AMT)] }));
  assert.equal(r.status, "expired");
});
test("B34-9 integer maths only: decimal USD -> BigInt micro units, exact tail 1..9999", async () => {
  assert.equal(base.usdToUnits("0.1"), 100000n);
  assert.equal(base.usdToUnits("199.000001"), 199000001n);
  assert.equal(base.formatUnits(AMT), "199.000123");
  const q1 = await base.createQuote(env, 199, { ...deps(), randomTail: 1 });
  const q2 = await base.createQuote(env, 199, { ...deps(), randomTail: 9999 });
  assert.equal(q1.amountUnits, "199000001");
  assert.equal(q2.amountUnits, "199009999");
  assert.match(q1.amountUnits, /^[0-9]+$/);
  assert.equal(q1.startBlock, 200);
  assert.throws(() => base.usdToUnits("1.2345678"));
});
test("B34-10 one transfer cannot pay two quotes (UNIQUE tx_hash/log_index)", async () => {
  const { D1, db } = newDb();
  const e = { ...env, DB: D1 };
  db.prepare("INSERT INTO ad_orders (id,placement,company,category,email,amount_usd,invoice_id) VALUES (1,'banner','C','cat','c@example.com',199,'usdc:a')").run();
  db.prepare("INSERT INTO ad_orders (id,placement,company,category,email,amount_usd,invoice_id) VALUES (2,'banner','C','cat','c@example.com',199,'usdc:b')").run();
  // earlier revision: two OPEN quotes cannot share an amount (partial UNIQUE index).
  db.prepare("INSERT INTO usdc_quotes (id,kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES (1,'ad','1','199',?,'100','pending',?)").run(String(AMT), new Date().toISOString());
  db.prepare("INSERT INTO usdc_quotes (id,kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES (2,'ad','2','199',?,'100','pending',?)").run(String(AMT + 1n), new Date().toISOString());
  const d = deps({ logs: [mkLog(AMT)] });
  const r1 = await settleUsdcQuote(e, db.prepare("SELECT * FROM usdc_quotes WHERE id=1").get(), d);
  // Quote 1 is paid, so its amount is free again. Point quote 2 at the SAME
  // transfer: UNIQUE(tx_hash,log_index) must still stop a second claim.
  db.prepare("UPDATE usdc_quotes SET amount_units=? WHERE id=2").run(String(AMT));
  const r2 = await settleUsdcQuote(e, db.prepare("SELECT * FROM usdc_quotes WHERE id=2").get(), d);
  assert.equal(r1.activated, true);
  assert.equal(r2.activated, false);
  assert.equal(db.prepare("SELECT status FROM usdc_quotes WHERE id=2").get().status, "pending");
  assert.equal(db.prepare("SELECT count(*) AS n FROM auto_release_alerts").get().n, 1); // one alert only
  assert.equal(db.prepare("SELECT status FROM ad_orders WHERE id=1").get().status, "paid");
  assert.equal(db.prepare("SELECT status FROM ad_orders WHERE id=2").get().status, "pending");
  db.close();
});
test("B34-11 paid USDC boost reuses applyBoostOnPaid -> boosted_until (same path)", async () => {
  const { D1, db } = newDb();
  db.prepare("INSERT INTO posts (id,origin,dest,miles,rate,pickup_window,terms) VALUES (7,'A','B',100,500,'Nov 26','net30')").run();
  db.prepare("INSERT INTO btc_payments (id,load_id,provider,amount_sats,status,kind) VALUES ('usdc-7',7,'usdc',0,'pending','boost')").run();
  db.prepare("INSERT INTO usdc_quotes (id,kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES (3,'boost','usdc-7','3',?,'100','pending',?)").run("3000123", new Date().toISOString());
  const e = { ...env, DB: D1 };
  const r = await settleUsdcQuote(e, db.prepare("SELECT * FROM usdc_quotes WHERE id=3").get(), deps({ logs: [mkLog(3000123n)] }));
  assert.equal(r.activated, true);
  assert.ok(db.prepare("SELECT boosted_until FROM posts WHERE id=7").get().boosted_until);
  assert.equal(db.prepare("SELECT status FROM btc_payments WHERE id='usdc-7'").get().status, "paid");
  db.close();
});
test("B34-12 config flag only; unset env hides USDC and does not leak the address", async () => {
  const off = await (await configGet({ env: { DB: null } })).json();
  assert.equal(off.usdcBase, false);
  assert.equal("usdcAddress" in off, false);
  const on = await (await configGet({ env })).json();
  assert.equal(on.usdcBase, true);
  assert.equal("usdcAddress" in on, false);
});
test("B34-13 every USDC route 503 when env unset; BTC default unaffected", async () => {
  const { D1, db } = newDb();
  const req = (body) => new Request("https://example.com/api/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const e = { DB: D1 };
  assert.equal((await adOrderPost({ env: e, request: req({ pay: "usdc", placement: "banner", company: "C", category: "cat", email: "c@example.com" }) })).status, 503);
  assert.equal((await boostPost({ env: e, params: { id: "7" }, request: req({ pay: "usdc" }) })).status, 503);
  assert.equal((await statusGet({ env: e, params: { id: "1" } })).status, 503);
  assert.equal((await adminGet({ env: e, request: new Request("https://example.com/api/admin/usdc") })).status, 503);
  // default BTC path still creates a BTCPay invoice and NO usdc quote row
  db.prepare("INSERT INTO posts (id,origin,dest,miles,rate,pickup_window,terms) VALUES (7,'A','B',100,500,'Nov 26','net30')").run();
  const oldFetch = globalThis.fetch; globalThis.fetch = rpcFetch();
  try {
    const r = await boostPost({ env: { ...e, BTCPAY_URL: "https://btcpay.example", BTCPAY_STORE_ID: "s", BTCPAY_API_KEY: "k", BTC_PROVIDER: "btcpay" }, params: { id: "7" }, request: req({}) });
    assert.equal(r.status, 201);
    const j = await r.json();
    assert.equal(j.amountSats, 5000);
    assert.equal(j.pay, undefined);
  } finally { globalThis.fetch = oldFetch; }
  assert.equal(db.prepare("SELECT count(*) AS n FROM usdc_quotes").get().n, 0);
  db.close();
});
