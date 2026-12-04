// TLC Ops earlier revision — OFFLINE checks for the the reviewer 19 fixes. Stubbed RPC + stub D1.
// No network, no wallet, no signing, no money. node:sqlite stands in for D1.
// A per-URL RPC stub lets us prove a second source is really used for "paid".
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const ADDR = "0x1111111111111111111111111111111111111111";
const CONTRACT = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
// earlier revision: URL A is the KEYED PRIMARY (label "primary"); URL B is the second
// provider. A paid quote needs the primary receipt plus an independent source.
const URLS = ["https://primary.example/rpc", "https://rpc-b-second.example/rpc"];
const AMT = 99000123n; // 99.000123 USDC

function newDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE rate_limits (ip TEXT, bucket INT, count INT DEFAULT 0, PRIMARY KEY(ip,bucket));
    CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, origin TEXT, dest TEXT, miles INT,
      rate INT, pickup_window TEXT, terms TEXT DEFAULT 'net30', status TEXT DEFAULT 'open',
      boosted_until TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE btc_payments (id TEXT PRIMARY KEY, load_id INT, provider TEXT, amount_sats INT,
      invoice TEXT, hash TEXT, address TEXT, status TEXT DEFAULT 'pending', created_at TEXT DEFAULT (datetime('now')),
      settled_at TEXT, txid TEXT, raw TEXT, kind TEXT);
    CREATE TABLE ad_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, placement TEXT, company TEXT,
      category TEXT, email TEXT, amount_usd INT, invoice_id TEXT, status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')), paid_at TEXT);
    CREATE TABLE auto_release_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, audit_id INT,
      line TEXT, delivered INT DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE usdc_quotes (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL,
      ref_id TEXT NOT NULL, usd TEXT NOT NULL, amount_units INTEGER NOT NULL, start_block INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', tx_hash TEXT, log_index INT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), paid_at TEXT, UNIQUE(tx_hash, log_index));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_usdc_quotes_pending_amount
      ON usdc_quotes(amount_units) WHERE status='pending';
  `);
  const D1 = {
    prepare(sql) {
      const st = db.prepare(sql);
      const wrap = (...args) => ({
        run: () => { const r = st.run(...args); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
        first: () => st.get(...args), all: () => ({ results: st.all(...args) }),
      });
      return { bind: wrap, run: wrap().run, first: wrap().first, all: wrap().all };
    },
  };
  return { D1, db };
}

const hex = (n) => "0x" + BigInt(n).toString(16);
function word(n) { return "0x" + BigInt(n).toString(16).padStart(64, "0"); }
function mkLog(amountUnits, opts = {}) {
  return {
    address: opts.address || CONTRACT,
    data: word(amountUnits),
    topics: [TOPIC, "0x" + "0".repeat(64), "0x" + "0".repeat(24) + ADDR.slice(2)],
    transactionHash: opts.tx || "0xTX1",
    logIndex: hex(opts.logIndex == null ? 3 : opts.logIndex),
    blockNumber: hex(opts.block == null ? 190 : opts.block),
  };
}

// Per-URL stub: URL A is consulted first by scanTransfers, URL B is the second read.
function rpcFetch(o = {}) {
  return async function (url, opts = {}) {
    const b = JSON.parse(opts.body || "{}");
    const isB = String(url).includes("second");
    const logs = isB ? (o.logsB || []) : (o.logsA || []);
    let result;
    if (b.method === "eth_chainId") result = (isB ? o.chainB : o.chainA) || "0x2105";
    else if (b.method === "eth_blockNumber") result = hex(o.latest == null ? 200 : o.latest);
    else if (b.method === "eth_getLogs") {
      if (isB && o.logsBFail) throw new Error("second getLogs down");
      const q = (b.params && b.params[0]) || {};
      const lo = Number(BigInt(q.fromBlock || "0x0"));
      const hi = Number(BigInt(q.toBlock || "0xffffffffff"));
      result = logs.filter((l) => {
        const bn = Number(BigInt(l.blockNumber || "0x0"));
        return bn >= lo && bn <= hi;
      });
    } else if (b.method === "eth_getTransactionReceipt") {
      if (isB && o.secondFail) throw new Error("second RPC down");
      result = isB && o.noReceipt ? null : { status: "0x1", logs: isB ? (o.receiptB || logs) : (o.receiptA || logs) };
    }
    return { ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
  };
}

const base = await import("../functions/lib/usdc/base.js");
const { alertAdPaid } = await import("../functions/lib/ads.js");
const { onRequestPost: adOrderPost } = await import("../functions/api/ads/order/index.js");

const env = { USDC_BASE_ADDRESS: ADDR, USDC_BASE_CONFIRMATIONS: "5", DB: null,
  BASE_RPC_URL_PRIMARY: URLS[0], BASE_RPC_URLS: URLS[1] };
const deps = (o = {}) => Object.assign({ fetch: rpcFetch(o), rpcUrls: URLS,
  confirmations: 5, latestBlock: 200, primaryBlock: 200 }, o);
function quote(over = {}) {
  return { id: 1, kind: "ad", ref_id: "1", usd: "99", amount_units: String(AMT),
    start_block: 100, status: "pending", created_at: new Date().toISOString(), ...over };
}

// ---- Fix 1: partial UNIQUE amount + bounded tail regeneration ----
test("B36-1a two OPEN quotes at the same price get DIFFERENT exact amounts", async () => {
  const { D1, db } = newDb();
  const e = { ...env, DB: D1 };
  const req = () => new Request("https://example.com/api/ads/order", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ placement: "rectangle", company: "C", category: "cat", email: "c@example.com", pay: "usdc" }),
  });
  const oldFetch = globalThis.fetch; globalThis.fetch = rpcFetch();
  try {
    const r1 = await adOrderPost({ env: e, request: req() });
    const r2 = await adOrderPost({ env: e, request: req() });
    assert.equal(r1.status, 201); assert.equal(r2.status, 201);
    const j1 = await r1.json(), j2 = await r2.json();
    assert.equal(j1.pay, "usdc"); assert.equal(j2.pay, "usdc");
    // formatUnits() strips trailing zeros, so a tail of e.g. 3870 renders as
    // "99.00387" (5 decimals) while amountUnits stays the exact integer.
    assert.match(j1.amountUsdc, /^99\.00\d{1,4}$/);
    assert.notEqual(j1.amountUnits, j2.amountUnits);
    const rows = db.prepare("SELECT amount_units,status FROM usdc_quotes ORDER BY id").all();
    assert.equal(rows.length, 2);
    assert.notEqual(rows[0].amount_units, rows[1].amount_units);
    assert.deepEqual(rows.map((r) => r.status), ["pending", "pending"]);
  } finally { globalThis.fetch = oldFetch; db.close(); }
});

test("B36-1b bounded retries then a clear error when every tail collides", async () => {
  const { D1 } = newDb();
  const insert = async () => { throw new Error("UNIQUE constraint failed: usdc_quotes.amount_units"); };
  await assert.rejects(
    base.createQuote(env, "99", { ...deps(), randomTail: 1, maxTailRetries: 3 }, insert),
    /could not allocate a unique USDC amount after 3 attempts/
  );
  // and a collision on the FIRST attempt is recovered by the next tail
  let n = 0;
  const q = await base.createQuote(env, "99", { ...deps(), randomTails: [7, 8] }, async (c) => {
    n++; if (n === 1) throw new Error("UNIQUE constraint failed: usdc_quotes.amount_units");
  });
  assert.equal(n, 2);
  assert.equal(q.amountUnits, "99000008");
});

// ---- Fix 2: never match a transfer from the quote's own start block ----
test("B36-2 a transfer in start_block does not pay; start+1 does", async () => {
  const sameBlock = mkLog(AMT, { block: 190 });
  const before = await base.checkPaid(env, quote({ start_block: 190 }),
    deps({ confirmations: 5, logsA: [sameBlock], receiptA: [sameBlock], receiptB: [sameBlock] }));
  assert.equal(before.status, "pending");
  assert.match(before.note, /no exact transfer/);
  const nextBlock = mkLog(AMT, { block: 191 });
  const after = await base.checkPaid(env, quote({ start_block: 190 }),
    deps({ confirmations: 5, logsA: [nextBlock], receiptA: [nextBlock], receiptB: [nextBlock] }));
  assert.equal(after.status, "paid");
});

// ---- Fix 3: a second RPC must confirm the SAME log before "paid" ----
test("B36-3a matching receipt on a second RPC => paid", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({ logsA: [l], receiptA: [l], receiptB: [l] }));
  assert.equal(r.status, "paid");
});
test("B36-3b second RPC down => pending, never paid", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({ logsA: [l], receiptA: [l], receiptB: [l], secondFail: true }));
  assert.equal(r.status, "pending");
  assert.match(r.note, /second RPC unavailable/);
});
test("B36-3c second RPC shows a DIFFERENT amount => pending", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({ logsA: [l], receiptA: [l], receiptB: [mkLog(AMT + 1n)] }));
  assert.equal(r.status, "pending");
  assert.match(r.note, /did not confirm/);
});
test("B36-3d second RPC shows a DIFFERENT block => pending", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({ logsA: [l], receiptA: [l], receiptB: [mkLog(AMT, { block: 191 })] }));
  assert.equal(r.status, "pending");
});
test("B36-3e only one configured RPC cannot yield paid", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({ rpcUrls: [URLS[0]], logsA: [l], receiptA: [l] }));
  assert.equal(r.status, "pending");
  assert.match(r.note, /second RPC unavailable/);
});

// ---- Fix 4: env confirmations below 1 is refused ----
test("B36-4 env USDC_BASE_CONFIRMATIONS=0 falls back to 30", async () => {
  const l = mkLog(AMT, { block: 199 }); // 2 confirmations at latest=200
  const r = await base.checkPaid({ ...env, USDC_BASE_CONFIRMATIONS: "0" }, quote(),
    deps({ confirmations: undefined, logsA: [l], receiptA: [l], receiptB: [l] }));
  assert.equal(r.status, "pending");
  assert.match(r.note, /awaiting confirmations \(2\/30\)/);
  assert.equal(base.confirmationsFor({ USDC_BASE_CONFIRMATIONS: "-2" }), 30);
  assert.equal(base.confirmationsFor({ USDC_BASE_CONFIRMATIONS: "3" }), 3);
});

// ---- Fix 5: display from integer units, no float ----
test("B36-5 alert uses exact integer units; legacy text is padded without a float", async () => {
  const { D1, db } = newDb();
  await alertAdPaid({ DB: D1 }, { id: 9, placement: "rectangle", company: "C", category: "cat",
    email: "c@example.com", invoice_id: "usdc:x", amount_usd: 99, amount_units: "99000123" });
  await alertAdPaid({ DB: D1 }, { id: 10, placement: "banner", company: "C", category: "cat",
    email: "c@example.com", invoice_id: "inv", amount_usd: "199.999999" });
  const lines = db.prepare("SELECT line FROM auto_release_alerts ORDER BY id").all().map((r) => r.line);
  assert.match(lines[0], /\| \$99\.000123 \|/);
  assert.match(lines[1], /\| \$199\.99 \|/);
  assert.equal(base.formatUnits("5000000"), "5");
  db.close();
});
