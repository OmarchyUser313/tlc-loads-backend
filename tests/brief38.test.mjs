// TLC Ops earlier revision — OFFLINE failing-before / passing-after checks for fixes 1-6.
// Stubbed RPC + D1. No network, no wallet, no signing, no money, no real secret.
// Run in earlier revision source: the 6 FIX-* groups FAIL. In earlier revision: all PASS.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

const ADDR = "0x1111111111111111111111111111111111111111";
const CONTRACT = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const PRIMARY = "https://primary.example/rpc";   // keyed primary (label: primary)
const PUB1 = "https://public1.example/rpc";       // label: public-1
const PUB2 = "https://public2.example/rpc";       // label: public-2
const AMT = 5004991n;

// Modules that do not exist in earlier revision are imported defensively so a missing
// module makes just its tests fail instead of aborting the whole file.
async function tryImport(p) { try { return await import(p); } catch (e) { return null; } }

const base = await import("../functions/lib/usdc/base.js");
const { onRequestGet: adminGet } = await import("../functions/api/admin/usdc.js");
const { onRequestPost: reportPost } = await import("../functions/api/admin/usdc/report.js");
const { onRequestGet: openGet } = await import("../functions/api/usdc/open.js");
const timing = await tryImport("../functions/lib/timing.js");
const unmatchedRoute = await tryImport("../functions/api/admin/usdc/unmatched.js");

function newDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE rate_limits (ip TEXT, bucket INT, count INT DEFAULT 0, PRIMARY KEY(ip,bucket));
    CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, origin TEXT, dest TEXT, miles INT,
      rate INT, pickup_window TEXT, terms TEXT DEFAULT 'net30', status TEXT DEFAULT 'open',
      boosted_until TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE btc_payments (id TEXT PRIMARY KEY, load_id INT, provider TEXT, amount_sats INT,
      invoice TEXT, status TEXT DEFAULT 'pending', created_at TEXT DEFAULT (datetime('now')),
      settled_at TEXT, txid TEXT, kind TEXT);
    CREATE TABLE ad_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, placement TEXT, company TEXT,
      category TEXT, email TEXT, amount_usd INT, status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')), paid_at TEXT);
    CREATE TABLE auto_release_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, audit_id INT,
      line TEXT, delivered INT DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE usdc_quotes (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL,
      ref_id TEXT NOT NULL, usd TEXT NOT NULL, amount_units INTEGER NOT NULL, start_block INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', tx_hash TEXT, log_index INT, sources TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), paid_at TEXT, UNIQUE(tx_hash, log_index));
    CREATE UNIQUE INDEX IF NOT EXISTS idx_usdc_quotes_pending_amount
      ON usdc_quotes(amount_units) WHERE status='pending';
    CREATE TABLE usdc_watcher_sightings (id INTEGER PRIMARY KEY AUTOINCREMENT,
      quote_id INTEGER NOT NULL, tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL,
      block_number INTEGER NOT NULL, amount_units TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(quote_id,tx_hash,log_index));
    CREATE TABLE usdc_unmatched_transfers (id INTEGER PRIMARY KEY AUTOINCREMENT,
      tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, block_number INTEGER NOT NULL,
      amount_units TEXT NOT NULL, seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(tx_hash, log_index));
  `);
  const D1 = { prepare(sql) {
    const st = db.prepare(sql);
    const wrap = (...a) => ({
      run: () => { const r = st.run(...a); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
      first: () => st.get(...a), all: () => ({ results: st.all(...a) }),
    });
    return { bind: wrap, run: wrap().run, first: wrap().first, all: wrap().all };
  } };
  return { D1, db };
}

const hex = (n) => "0x" + BigInt(n).toString(16);
const word = (n) => "0x" + BigInt(n).toString(16).padStart(64, "0");
function mkLog(amountUnits, o = {}) {
  return {
    address: o.address || CONTRACT, data: word(amountUnits),
    topics: [TOPIC, "0x" + "0".repeat(64), "0x" + "0".repeat(24) + ADDR.slice(2)],
    transactionHash: o.tx || ("0x" + "a".repeat(64)),
    logIndex: hex(o.logIndex == null ? 3 : o.logIndex),
    blockNumber: hex(o.block == null ? 190 : o.block),
  };
}
function sight(m, over = {}) {
  return { txHash: m.transactionHash || m.txHash, logIndex: Number(BigInt(m.logIndex || "0x3")),
    blockNumber: Number(BigInt(m.blockNumber || "0xbe")), amountUnits: String(AMT), ...over };
}

// Per-URL stub. PRIMARY is the keyed source; public1/public2 are public.
function rpcFetch(o = {}) {
  return async function (url, opts = {}) {
    const u = String(url);
    const isPrimary = u.includes("primary");
    const isB = u.includes("public2");
    if (isPrimary && o.primaryFail) throw new Error("keyed RPC down");
    if (isB && o.secondFail) throw new Error("second RPC down");
    const b = JSON.parse(opts.body || "{}");
    let result = null;
    if (b.method === "eth_chainId") {
      result = isPrimary ? (o.chainP || "0x2105") : isB ? (o.chainB || "0x2105") : (o.chainA || "0x2105");
    } else if (b.method === "eth_blockNumber") {
      result = hex(isPrimary && o.primaryBlock != null ? o.primaryBlock : (o.latest == null ? 200 : o.latest));
    } else if (b.method === "eth_getLogs") {
      const q = (b.params && b.params[0]) || {};
      const lo = Number(BigInt(q.fromBlock || "0x0")), hi = Number(BigInt(q.toBlock || "0xffffffff"));
      const src = isPrimary ? (o.logsP || []) : isB ? (o.logsB || []) : (o.logsA || []);
      result = src.filter((l) => { const bn = Number(BigInt(l.blockNumber || "0x0")); return bn >= lo && bn <= hi; });
    } else if (b.method === "eth_getTransactionReceipt") {
      if (o.noReceipt) result = null;
      else {
        const src = isPrimary ? (o.receiptP || o.logsP || []) : isB ? (o.receiptB || o.logsB || []) : (o.receiptA || o.logsA || []);
        result = { status: o.receiptStatus || "0x1", logs: src };
      }
    }
    return { ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
  };
}

const env = { USDC_BASE_ADDRESS: ADDR, USDC_BASE_CONFIRMATIONS: "5", DB: null,
  BASE_RPC_URL_PRIMARY: PRIMARY, BASE_RPC_URLS: PUB1 + "," + PUB2 };
const deps = (o = {}) => Object.assign({ fetch: rpcFetch(o), rpcUrls: [PRIMARY, PUB1, PUB2],
  confirmations: 5, latestBlock: 200, primaryBlock: 200 }, o);
function quote(over = {}) {
  return { id: 1, kind: "boost", ref_id: "1", usd: "5", amount_units: String(AMT),
    start_block: 100, status: "pending", created_at: new Date().toISOString(), ...over };
}
function req(path, body, secret = "watcher-secret", method = "POST") {
  return new Request("https://example.com" + path, {
    method, headers: { "content-type": "application/json", "x-watcher-secret": secret },
    ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
  });
}
function src(rel) { return readFileSync(new URL(rel, import.meta.url), "utf8"); }

// ---------- FIX 1: two genuinely independent sources; keyed primary mandatory ----------
test("FIX1 public site hit + watcher sighting with keyed primary DOWN stays pending (earlier revision paid)", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({
    logsA: [l], primaryFail: true, watcherSightings: [sight(l)],
  }));
  assert.equal(r.status, "pending");
  assert.equal(r.note, "seen by watcher"); // sighting kept, not paid
});
test("FIX1 no keyed primary configured => pending; one public source never pays", async () => {
  const l = mkLog(AMT);
  const noPrimary = { ...env, BASE_RPC_URL_PRIMARY: "" };
  const r = await base.checkPaid(noPrimary, quote(), deps({
    logsA: [l], watcherSightings: [sight(l)], rpcUrls: [PUB1, PUB2],
  }));
  assert.equal(r.status, "pending");
});
test("FIX1 primary + watcher pays and RECORDS the two sources", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({
    logsP: [l], receiptP: [l], watcherSightings: [sight(l)],
  }));
  assert.equal(r.status, "paid");
  assert.deepEqual(r.sources, ["primary", "watcher"]);
});
test("FIX1 primary + a DIFFERENT provider pays, sources recorded", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({ logsP: [l], receiptP: [l], receiptB: [l] }));
  assert.equal(r.status, "paid");
  assert.deepEqual(r.sources, ["primary", "public-2"]);
});

// ---------- FIX 2: sighting covers the 10-block window; one primary receipt ----------
test("FIX2 5-minute-old transfer never seen by the status scan pays via sighting + primary receipt", async () => {
  // block 150 with latest 200 is outside the 30-block status window (171-200).
  const l = mkLog(AMT, { block: 150 });
  const r = await base.checkPaid(env, quote(), deps({
    logsP: [], logsA: [], logsB: [], receiptP: [l], watcherSightings: [sight(l, { blockNumber: 150 })],
  }));
  assert.equal(r.status, "paid");
  assert.equal(r.blockNumber, 150);
  assert.deepEqual(r.sources, ["primary", "watcher"]);
});
test("FIX2 sighting whose receipt the primary does not confirm stays pending (public cannot substitute)", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({
    primaryFail: true, receiptA: [l], receiptB: [l], watcherSightings: [sight(l)],
  }));
  assert.equal(r.status, "pending");
  assert.equal(r.note, "seen by watcher");
});
test("FIX2 primary confirmation is ONE receipt read on the keyed primary, no log scan", async () => {
  assert.equal(typeof base.verifyOnPrimaryReceipt, "function", "primary-only verifier missing");
  const l = mkLog(AMT);
  const calls = [];
  const f = async (url, opts = {}) => {
    const b = JSON.parse(opts.body || "{}");
    calls.push({ url: String(url), method: b.method });
    let result = null;
    if (b.method === "eth_chainId") result = "0x2105";
    else if (b.method === "eth_blockNumber") result = hex(200);
    else if (b.method === "eth_getTransactionReceipt") result = { status: "0x1", logs: [l] };
    return { ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
  };
  const r = await base.verifyOnPrimaryReceipt(env, sight(l), { fetch: f, primaryBlock: 200 });
  assert.equal(r.ok, true);
  const receipts = calls.filter((c) => c.method === "eth_getTransactionReceipt");
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].url, PRIMARY);
  assert.equal(calls.filter((c) => c.method === "eth_getLogs").length, 0);
});
test("FIX2 primary receipt with failed status or wrong confirmations does not confirm", async () => {
  const l = mkLog(AMT);
  const bad = await base.checkPaid(env, quote(), deps({
    logsP: [], watcherSightings: [sight(l)], receiptP: [l], receiptStatus: "0x0",
  }));
  assert.equal(bad.status, "pending");
  const young = await base.checkPaid(env, quote(), deps({
    logsP: [], watcherSightings: [sight(l)], receiptP: [l], primaryBlock: 199, // 10 confs >= 5
  }));
  assert.equal(young.status, "paid");
  const tooYoung = await base.checkPaid(env, quote(), deps({
    logsP: [], watcherSightings: [sight(l)], receiptP: [l], primaryBlock: 191, // 2 < 5
  }));
  assert.equal(tooYoung.status, "pending");
  assert.equal(tooYoung.note, "seen by watcher"); // sighting kept, not paid
  const direct = await base.verifyOnPrimaryReceipt(env, sight(l),
    { fetch: rpcFetch({ receiptP: [l] }), primaryBlock: 191 });
  assert.equal(direct.ok, false); // primary's own block number enforces confirmations
});

// ---------- FIX 3: USDC_WATCHER_SOLE_OK removed entirely ----------
test("FIX3 USDC_WATCHER_SOLE_OK=1 no longer pays a sighting on its own", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid({ ...env, USDC_WATCHER_SOLE_OK: "1" }, quote(), deps({
    primaryFail: true, watcherSightings: [sight(l)],
  }));
  assert.equal(r.status, "pending");
  assert.equal(src("../functions/lib/usdc/base.js").includes("USDC_WATCHER_SOLE_OK"), false);
});

// ---------- FIX 4: constant-time watcher-secret compare ----------
test("FIX4 timing-safe helper exists and hashes both sides; both routes use it", async () => {
  assert.ok(timing, "functions/lib/timing.js missing");
  assert.equal(await timing.safeEqual("watcher-secret", "watcher-secret"), true);
  assert.equal(await timing.safeEqual("watcher-secret", "watchEr-secret"), false);
  assert.match(src("../functions/api/admin/usdc/report.js"), /safeEqual\(/);
  assert.match(src("../functions/api/usdc/open.js"), /safeEqual\(/);
  const { D1, db } = newDb();
  const e = { ...env, DB: D1, USDC_WATCHER_SECRET: "watcher-secret", ADMIN_SECRET: "admin-s" };
  db.prepare("INSERT INTO usdc_quotes (id,kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES (1,'boost','1','5',?,'100','pending',?)")
    .run(String(AMT), new Date().toISOString());
  const body = { quoteId: 1, txHash: "0x" + "b".repeat(64), logIndex: 3, block: 150, amountUnits: String(AMT) };
  assert.equal((await reportPost({ env: e, request: req("/api/admin/usdc/report", body, "wrong") })).status, 401);
  assert.equal((await reportPost({ env: e, request: req("/api/admin/usdc/report", body, "watcher-secret") })).status, 200);
  const o = await openGet({ env: e, request: req("/api/usdc/open", null, "watcher-secret", "GET") });
  assert.equal(o.status, 200);
  db.close();
});

// ---------- FIX 5: no raw RPC URL on a loggable/returnable object ----------
test("FIX5 scanTransfers attaches a provider LABEL, never the raw rpcUrl", async () => {
  const l = mkLog(AMT);
  const transfers = await base.scanTransfers(env, 180, 200, deps({ logsP: [l] }));
  assert.equal(transfers.length, 1);
  assert.equal("rpcUrl" in transfers[0], false);
  assert.equal(transfers[0].rpcLabel, "primary");
});

// ---------- FIX 6: unmatched transfers stored by watcher, shown to admin ----------
test("FIX6 unmatched route stores once under watcher secret; admin view shows them without RPC", async () => {
  assert.ok(unmatchedRoute, "functions/api/admin/usdc/unmatched.js missing");
  const { D1, db } = newDb();
  const e = { ...env, DB: D1, ADMIN_SECRET: "admin-s", USDC_WATCHER_SECRET: "watcher-secret" };
  const u = { txHash: "0x" + "c".repeat(64), logIndex: 7, block: 180, amountUnits: String(AMT + 99n) };
  const r1 = await unmatchedRoute.onRequestPost({ env: e, request: req("/api/admin/usdc/unmatched", u) });
  assert.equal(r1.status, 200);
  assert.equal((await r1.json()).recorded, true);
  const r2 = await unmatchedRoute.onRequestPost({ env: e, request: req("/api/admin/usdc/unmatched", u) });
  assert.equal((await r2.json()).recorded, false);
  assert.equal(db.prepare("SELECT count(*) n FROM usdc_unmatched_transfers").get().n, 1);
  assert.equal((await unmatchedRoute.onRequestPost({ env: e, request: req("/api/admin/usdc/unmatched", u, "bad") })).status, 401);
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error("public RPC 429"); };
  try {
    const a = await adminGet({ env: e, request: new Request("https://example.com/api/admin/usdc",
      { headers: { "x-admin-secret": "admin-s" } }) });
    assert.equal(a.status, 200);
    const j = await a.json();
    assert.equal(j.unmatchedNote, null);
    assert.equal(j.unmatchedTransfers24h.length, 1);
    assert.equal(j.unmatchedTransfers24h[0].txHash, u.txHash);
    assert.equal(j.unmatchedTransfers24h[0].amountUnits, String(AMT + 99n));
  } finally { globalThis.fetch = oldFetch; db.close(); }
});
