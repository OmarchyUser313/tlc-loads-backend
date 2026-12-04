// TLC Ops earlier revision — OFFLINE checks for keyed-RPC hygiene, getLogs chunking,
// watcher-report validation and the two-source "paid" rule. Stubbed RPC + D1.
// No network, no wallet, no signing, no money, no real secret.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

const ADDR = "0x1111111111111111111111111111111111111111";
const CONTRACT = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const FAKE_KEY_URL = "https://base-mainnet.g.alchemy.com/v2/SUPERSECRETKEY1234567890123";
const PUB = "https://public.example/rpc";
const AMT = 5004991n;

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

// Per-URL stub. URL containing "second" is the independent second provider.
function rpcFetch(o = {}) {
  return async function (url, opts = {}) {
    const b = JSON.parse(opts.body || "{}");
    const isB = String(url).includes("second");
    let result = null;
    if (b.method === "eth_chainId") result = (isB ? o.chainB : o.chainA) || "0x2105";
    else if (b.method === "eth_blockNumber") result = hex(o.latest == null ? 200 : o.latest);
    else if (b.method === "eth_getLogs") {
      const q = (b.params && b.params[0]) || {};
      const lo = Number(BigInt(q.fromBlock || "0x0")), hi = Number(BigInt(q.toBlock || "0xffffffff"));
      result = (isB ? (o.logsB || []) : (o.logsA || [])).filter((l) => {
        const bn = Number(BigInt(l.blockNumber || "0x0")); return bn >= lo && bn <= hi;
      });
    } else if (b.method === "eth_getTransactionReceipt") {
      if (isB && o.secondFail) throw new Error("second RPC down");
      if (!isB && o.primaryFail) throw new Error("keyed RPC down");
      const logs = isB ? (o.receiptB || o.logsB || []) : (o.receiptA || o.logsA || []);
      result = (o.noReceipt && !isB) ? null : { status: "0x1", logs };
    }
    return { ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
  };
}

function countingFetch() {
  const calls = { getLogs: [], methods: {} };
  const f = async (url, opts = {}) => {
    const b = JSON.parse(opts.body || "{}");
    calls.methods[b.method] = (calls.methods[b.method] || 0) + 1;
    let result = null;
    if (b.method === "eth_chainId") result = "0x2105";
    else if (b.method === "eth_blockNumber") result = "0x3e8";
    else if (b.method === "eth_getLogs") {
      const q = b.params[0];
      calls.getLogs.push({ lo: Number(BigInt(q.fromBlock)), hi: Number(BigInt(q.toBlock)), url });
      result = [];
    } else if (b.method === "eth_getTransactionReceipt") result = { status: "0x1", logs: [] };
    return { ok: true, json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
  };
  return { f, calls };
}

const base = await import("../functions/lib/usdc/base.js");
const { settleUsdcQuote } = await import("../functions/lib/usdc/activate.js");
const { onRequestGet: configGet } = await import("../functions/api/config.js");
const { onRequestGet: statusGet } = await import("../functions/api/usdc/status/[id].js");
const { onRequestGet: openGet } = await import("../functions/api/usdc/open.js");
const { onRequestPost: reportPost } = await import("../functions/api/admin/usdc/report.js");

const env = {
  USDC_BASE_ADDRESS: ADDR, USDC_BASE_CONFIRMATIONS: "5", DB: null,
  BASE_RPC_URL_PRIMARY: PUB, BASE_RPC_URLS: "https://second.example/rpc",
};
const deps = (o = {}) => Object.assign({ fetch: rpcFetch(o), rpcUrls: [PUB, "https://second.example/rpc"],
  confirmations: 5, latestBlock: 200 }, o);
function quote(over = {}) {
  return { id: 1, kind: "boost", ref_id: "1", usd: "5", amount_units: String(AMT),
    start_block: 100, status: "pending", created_at: new Date().toISOString(), ...over };
}
function sight(m, over = {}) {
  return { txHash: m.transactionHash || m.txHash, logIndex: Number(BigInt(m.logIndex || "0x3")),
    blockNumber: Number(BigInt(m.blockNumber || "0xbe")), amountUnits: String(AMT), ...over };
}
function post(body, secret = "watcher-secret") {
  return new Request("https://example.com/api/admin/usdc/report", {
    method: "POST", headers: { "content-type": "application/json", "x-watcher-secret": secret },
    body: JSON.stringify(body),
  });
}

// ---------- A2: the keyed URL/key never leaves the server ----------
test("B37-A2 keyed RPC is tried first; errors name labels only", async () => {
  assert.equal(base.rpcUrls({ BASE_RPC_URL_PRIMARY: FAKE_KEY_URL, BASE_RPC_URLS: PUB })[0], FAKE_KEY_URL);
  assert.equal(base.rpcLabel(FAKE_KEY_URL, { BASE_RPC_URL_PRIMARY: FAKE_KEY_URL }), "primary");
  assert.equal(base.rpcLabel(PUB, { BASE_RPC_URL_PRIMARY: FAKE_KEY_URL, BASE_RPC_URLS: PUB }), "public-1");
  const leakFetch = async () => ({ ok: true, json: async () => ({
    jsonrpc: "2.0", id: 1, error: { code: -32000,
      message: "alchemy /v2/SUPERSECRETKEY1234567890123 rate limit" },
  }) });
  const e = { ...env, BASE_RPC_URL_PRIMARY: FAKE_KEY_URL, BASE_RPC_URLS: PUB };
  const r = await base.checkPaid(e, quote(), { fetch: leakFetch, rpcUrls: [FAKE_KEY_URL], confirmations: 5, latestBlock: 200 });
  assert.match(r.note, /^RPC unavailable: primary RPC/);
  const cfg = await (await configGet({ env: e })).text();
  const bodies = [JSON.stringify(r), cfg, JSON.stringify(base.formatUnits(AMT))];
  for (const b of bodies) assert.equal(/alchemy|\/v2\//i.test(b), false, "leaked in body: " + b);
});

test("B37-A2 status/config/admin responses contain no key material", async () => {
  const { D1, db } = newDb();
  db.prepare("INSERT INTO usdc_quotes (id,kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES (1,'boost','1','5',?,'100','pending',?)")
    .run(String(AMT), new Date().toISOString());
  const e = { ...env, DB: D1, BASE_RPC_URL_PRIMARY: FAKE_KEY_URL,
    ADMIN_SECRET: "admin-s", USDC_WATCHER_SECRET: "watcher-secret" };
  const leakFetch = async () => ({ ok: true, json: async () => ({
    jsonrpc: "2.0", id: 1, error: { code: -32000, message: "alchemy /v2/SUPERSECRETKEY1234567890123 denied" },
  }) });
  const oldFetch = globalThis.fetch; globalThis.fetch = leakFetch;
  try {
    const s = await statusGet({ env: e, params: { id: "1" } });
    const cfg = await configGet({ env: e });
    const bodies = [await s.text(), await cfg.text()];
    for (const b of bodies) {
      assert.equal(/alchemy|\/v2\//i.test(b), false, "leaked: " + b);
      assert.equal(b.includes("SUPERSECRETKEY"), false);
    }
  } finally { globalThis.fetch = oldFetch; db.close(); }
});

// ---------- A3: real getLogs limit, chunking and call cap ----------
test("B37-A3 default chunk = measured 10-block limit, cap = 3 calls", async () => {
  assert.equal(base.DEFAULT_LOG_CHUNK, 10);
  assert.equal(base.MAX_GETLOGS_CALLS_PER_STATUS, 3);
  const { f, calls } = countingFetch();
  const t = await base.scanTransfers(env, 1, 1000, { fetch: f, chunk: 10, maxGetLogsCalls: 3 });
  assert.equal(t.length, 0);
  assert.equal(calls.getLogs.length, 3);
  for (const c of calls.getLogs) assert.ok((c.hi - c.lo + 1) <= 10, "range over 10 blocks");
  assert.equal(calls.getLogs[0].lo, 971);
  assert.equal(calls.getLogs[2].hi, 1000);
  const one = countingFetch();
  await base.scanTransfers(env, 1, 1000, { fetch: one.f, chunk: 10, maxGetLogsCalls: 1 });
  assert.equal(one.calls.getLogs.length, 1);
});

// ---------- B2: report route validation ----------
function reportEnv() {
  const { D1, db } = newDb();
  const e = { ...env, DB: D1, USDC_WATCHER_SECRET: "watcher-secret", ADMIN_SECRET: "admin-s" };
  db.prepare("INSERT INTO usdc_quotes (id,kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES (1,'boost','1','5',?,'100','pending',?)")
    .run(String(AMT), new Date().toISOString());
  db.prepare("INSERT INTO usdc_quotes (id,kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES (2,'boost','2','5',?,'100','pending',?)")
    .run(String(AMT + 1n), new Date().toISOString());
  return { e, db };
}
const GOOD = { quoteId: 1, txHash: "0x" + "b".repeat(64), logIndex: 3, block: 150, amountUnits: String(AMT) };

test("B37-B2 bad watcher secret => 401; admin secret is not accepted", async () => {
  const { e, db } = reportEnv();
  const r1 = await reportPost({ env: e, request: post(GOOD, "wrong") });
  assert.equal(r1.status, 401);
  const r2 = await reportPost({ env: e, request: post(GOOD, "admin-s") });
  assert.equal(r2.status, 401);
  db.close();
});
test("B37-B2 wrong amount refused; expired refused; reused tx refused", async () => {
  const { e, db } = reportEnv();
  const wrong = await reportPost({ env: e, request: post({ ...GOOD, amountUnits: String(AMT + 1n) }) });
  assert.equal(wrong.status, 400);
  db.prepare("UPDATE usdc_quotes SET created_at=? WHERE id=1").run(new Date(Date.now() - 2 * 3600e3).toISOString());
  const expired = await reportPost({ env: e, request: post(GOOD) });
  assert.equal(expired.status, 409);
  db.prepare("UPDATE usdc_quotes SET created_at=? WHERE id=1").run(new Date().toISOString());
  // already claimed by a paid quote
  db.prepare("UPDATE usdc_quotes SET status='paid', tx_hash=?, log_index=3 WHERE id=2").run(GOOD.txHash);
  const reused = await reportPost({ env: e, request: post(GOOD) });
  assert.equal(reused.status, 409);
  db.close();
});
test("B37-B2 valid report recorded; duplicate idempotent; watcher read route works", async () => {
  const { e, db } = reportEnv();
  const r = await reportPost({ env: e, request: post(GOOD) });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).recorded, true);
  assert.equal(db.prepare("SELECT count(*) n FROM usdc_watcher_sightings").get().n, 1);
  const dup = await reportPost({ env: e, request: post(GOOD) });
  assert.equal(dup.status, 200);
  assert.equal((await dup.json()).recorded, false);
  const req = (secret) => new Request("https://example.com/api/usdc/open", { headers: { "x-watcher-secret": secret } });
  const ok = await openGet({ env: e, request: req("watcher-secret") });
  assert.equal(ok.status, 200);
  const body = await ok.text();
  assert.equal(body.includes("0x1111111111111111111111111111111111111111"), false); // no address leak
  assert.equal((await openGet({ env: e, request: req("admin-s") })).status, 401);
  db.close();
});

// ---------- B3: two independent sources before "paid" ----------
test("B37-B3 watcher alone = seen, NOT paid", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({
    logsA: [], watcherSightings: [sight(l)], primaryFail: true,
  }));
  assert.equal(r.status, "pending");
  assert.equal(r.note, "seen by watcher");
  assert.equal(r.paid === true, false);
});
test("B37-B3 site hit + watcher sighting = paid even when second RPC is down", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({
    logsA: [l], secondFail: true, watcherSightings: [sight(l)],
  }));
  assert.equal(r.status, "paid");
  assert.equal(r.txHash, l.transactionHash);
});
test("B37-B3 watcher sighting + keyed receipt re-read = paid", async () => {
  const l = mkLog(AMT);
  const r = await base.checkPaid(env, quote(), deps({
    logsA: [], receiptA: [l], watcherSightings: [sight(l)],
  }));
  assert.equal(r.status, "paid");
});
test("B37-B3 watcher sighting for a DIFFERENT block cannot confirm", async () => {
  const l = mkLog(AMT, { block: 190 });
  const other = sight(l, { blockNumber: 191 });
  const r = await base.checkPaid(env, quote(), deps({
    logsA: [], receiptA: [], watcherSightings: [other],
  }));
  assert.equal(r.status, "pending");
});
test("B37-B3 earlier revision: USDC_WATCHER_SOLE_OK override removed; one source never pays", async () => {
  const l = mkLog(AMT);
  const off = await base.checkPaid(env, quote(), deps({ logsA: [], primaryFail: true, watcherSightings: [sight(l)] }));
  const on = await base.checkPaid({ ...env, USDC_WATCHER_SOLE_OK: "1" }, quote(),
    deps({ logsA: [], primaryFail: true, watcherSightings: [sight(l)] }));
  assert.equal(off.status, "pending");
  assert.equal(on.status, "pending"); // no one-source override survives
});
test("B37-B3 settleUsdcQuote still activates exactly once on a two-source match", async () => {
  const { D1, db } = newDb();
  db.prepare("INSERT INTO posts (id,origin,dest,miles,rate,pickup_window,terms) VALUES (7,'A','B',100,500,'Nov 26','net30')").run();
  db.prepare("INSERT INTO btc_payments (id,load_id,provider,amount_sats,status,kind) VALUES ('usdc-7',7,'usdc',0,'pending','boost')").run();
  db.prepare("INSERT INTO usdc_quotes (id,kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES (1,'boost','usdc-7','5',?,'100','pending',?)")
    .run(String(AMT), new Date().toISOString());
  const l = mkLog(AMT);
  const d = deps({ logsA: [], receiptA: [l], watcherSightings: [sight(l)] });
  const r1 = await settleUsdcQuote({ ...env, DB: D1 }, quote({ ref_id: "usdc-7", kind: "boost" }), d);
  const r2 = await settleUsdcQuote({ ...env, DB: D1 }, db.prepare("SELECT * FROM usdc_quotes WHERE id=1").get(), d);
  assert.equal(r1.activated, true);
  assert.equal(r2.activated, false);
  db.close();
});
