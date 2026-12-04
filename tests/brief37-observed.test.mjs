// TLC Ops earlier revision (observed route) — OFFLINE tests. No network, no real secret,
// no wallet, no signing of payments. Stubbed D1 via node:sqlite in memory.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const TEST_SECRET = "offline-hmac-secret-never-used-online";
const ADDR = "0x1111111111111111111111111111111111111111";
const AMT = 5004991n;
const TX = "0x" + "b".repeat(64);
const TX2 = "0x" + "c".repeat(64);

function newDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE posts (id INTEGER PRIMARY KEY AUTOINCREMENT, origin TEXT, dest TEXT,
      boosted_until TEXT, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE btc_payments (id TEXT PRIMARY KEY, load_id INT, provider TEXT, amount_sats INT,
      invoice TEXT, status TEXT DEFAULT 'pending', created_at TEXT DEFAULT (datetime('now')),
      settled_at TEXT, txid TEXT, kind TEXT);
    CREATE TABLE ad_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, placement TEXT, company TEXT,
      category TEXT, email TEXT, invoice_id TEXT, amount_usd INT, status TEXT DEFAULT 'pending',
      created_at TEXT DEFAULT (datetime('now')), paid_at TEXT);
    CREATE TABLE auto_release_alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, audit_id INT,
      line TEXT, delivered INT DEFAULT 0, created_at TEXT DEFAULT (datetime('now')));
    CREATE TABLE usdc_quotes (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL,
      ref_id TEXT NOT NULL, usd TEXT NOT NULL, amount_units INTEGER NOT NULL, start_block INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', tx_hash TEXT, log_index INT, sources TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')), paid_at TEXT, UNIQUE(tx_hash, log_index));
    CREATE TABLE usdc_observations (id INTEGER PRIMARY KEY AUTOINCREMENT, quote_id INTEGER NOT NULL,
      amount_units INTEGER NOT NULL, tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL,
      block_number INTEGER NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(tx_hash, log_index));
    CREATE TABLE usdc_watcher_sightings (id INTEGER PRIMARY KEY AUTOINCREMENT, quote_id INTEGER NOT NULL,
      tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, block_number INTEGER NOT NULL,
      amount_units TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(quote_id, tx_hash, log_index));
    CREATE TABLE usdc_unmatched_transfers (id INTEGER PRIMARY KEY AUTOINCREMENT, tx_hash TEXT NOT NULL,
      log_index INTEGER NOT NULL, block_number INTEGER NOT NULL, amount_units TEXT NOT NULL,
      seen_at TEXT NOT NULL DEFAULT (datetime('now')), UNIQUE(tx_hash, log_index));
  `);
  const D1 = {
    prepare(sql) {
      const st = db.prepare(sql);
      const wrap = (...a) => ({
        run: () => { const r = st.run(...a); return { meta: { changes: Number(r.changes) } }; },
        first: () => st.get(...a) || null,
        all: () => ({ results: st.all(...a) }),
      });
      return { bind: wrap, run: wrap().run, first: wrap().first, all: wrap().all };
    },
    async batch(stmts) {
      const out = [];
      db.exec("BEGIN");
      try {
        for (const s of stmts) out.push(await s.run());
        db.exec("COMMIT");
      } catch (e) { try { db.exec("ROLLBACK"); } catch {} throw e; }
      return out;
    },
  };
  return { D1, db };
}

const { onRequestPost } = await import("../functions/api/admin/usdc/observed.js");
const { onRequestGet: adminGet } = await import("../functions/api/admin/usdc.js");
const { activatePaidQuote } = await import("../functions/lib/usdc/activate.js");

function envWith(D1) {
  return {
    DB: D1, USDC_BASE_ADDRESS: ADDR, ADMIN_SECRET: "offline-admin-secret",
    USDC_WATCHER_SECRET: TEST_SECRET,
  };
}
const GOOD = { quoteAmountUnits: String(AMT), txHash: TX, logIndex: 3, blockNumber: 150 };

function hex(buf) {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, "0");
  return s;
}
async function signature(raw, secret) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
}
async function req(body = GOOD, opts = {}) {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  const sig = opts.noHeader ? null
    : opts.badSig ? "0".repeat(64)
    : await signature(raw, opts.secret == null ? TEST_SECRET : opts.secret);
  const headers = { "content-type": "application/json" };
  if (sig) headers[opts.header || "x-tlc-watcher"] = sig;
  if (opts.adminSecret) headers["x-admin-secret"] = opts.adminSecret;
  return new Request("https://example.com/api/admin/usdc/observed",
    { method: "POST", headers, body: raw });
}
function seed(db, over = {}) {
  const o = Object.assign({ id: 1, kind: "boost", ref: "usdc-7", units: String(AMT),
    status: "pending", created: new Date().toISOString() }, over);
  db.prepare("INSERT INTO posts (id,origin,dest) VALUES (7,'A','B')").run();
  db.prepare("INSERT INTO btc_payments (id,load_id,provider,amount_sats,status,kind) VALUES ('usdc-7',7,'usdc',0,'pending','boost')").run();
  db.prepare("INSERT INTO usdc_quotes (id,kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES (?,?,?,'5',?,100,?,?)")
    .run(o.id, o.kind, o.ref, o.units, o.status, o.created);
  return o;
}
const status = async (r) => ({ http: r.status, body: await r.json() });

// ---------- auth: HMAC over RAW body, constant time, no ADMIN_SECRET ----------
test("B37-obs missing / wrong signature => 401, no state change", async () => {
  const { D1, db } = newDb(); seed(db);
  const e = envWith(D1);
  const a = await status(await onRequestPost({ env: e, request: await req(GOOD, { noHeader: true }) }));
  const b = await status(await onRequestPost({ env: e, request: await req(GOOD, { badSig: true }) }));
  assert.equal(a.http, 401); assert.equal(b.http, 401);
  assert.equal(db.prepare("SELECT status FROM usdc_quotes WHERE id=1").get().status, "pending");
  assert.equal(db.prepare("SELECT count(*) n FROM usdc_observations").get().n, 0);
  db.close();
});
test("B37-obs ADMIN_SECRET is not accepted; env unset => 503; wrong env value => 401", async () => {
  const { D1, db } = newDb(); seed(db);
  const e = envWith(D1);
  const asAdmin = await onRequestPost({ env: e, request: await req(GOOD, { header: "x-admin-secret", adminSecret: "offline-admin-secret" }) });
  assert.equal(asAdmin.status, 401);
  const bodyAdmin = await onRequestPost({ env: { ...e, USDC_WATCHER_SECRET: "" }, request: await req({ ...GOOD, secret: "offline-admin-secret" }, { secret: "offline-admin-secret" }) });
  assert.equal(bodyAdmin.status, 503); // secret empty => 503, before body handling
  const wrongEnv = await onRequestPost({ env: { ...e, USDC_WATCHER_SECRET: "different-secret" }, request: await req() });
  assert.equal(wrongEnv.status, 401);
  const unset = await onRequestPost({ env: { ...e, USDC_WATCHER_SECRET: undefined }, request: await req() });
  assert.equal(unset.status, 503);
  assert.equal(db.prepare("SELECT status FROM usdc_quotes WHERE id=1").get().status, "pending");
  db.close();
});
test("B37-obs signature is over RAW bytes, not a re-serialized object", async () => {
  const { D1, db } = newDb(); seed(db);
  const raw = JSON.stringify(GOOD, null, 2) + " "; // same object, different bytes
  const sig = await signature(raw, TEST_SECRET);
  const r = new Request("https://example.com/api/admin/usdc/observed",
    { method: "POST", headers: { "content-type": "application/json", "x-tlc-watcher": sig }, body: raw });
  const out = await status(await onRequestPost({ env: envWith(D1), request: r }));
  assert.equal(out.http, 200);
  assert.equal(out.body.status, "paid");
  db.close();
});

// ---------- validation / amount resolution ----------
test("B37-obs amount mismatch (no pending quote) => 409, nothing written", async () => {
  const { D1, db } = newDb(); seed(db);
  const out = await status(await onRequestPost({ env: envWith(D1), request: await req({ ...GOOD, quoteAmountUnits: String(AMT + 1n) }) }));
  assert.equal(out.http, 409);
  assert.match(out.body.error, /no unique pending quote/i);
  assert.equal(db.prepare("SELECT status FROM usdc_quotes WHERE id=1").get().status, "pending");
  assert.equal(db.prepare("SELECT count(*) n FROM usdc_observations").get().n, 0);
  db.close();
});
test("B37-obs two pending quotes sharing one amount => 409, nothing written", async () => {
  const { D1, db } = newDb(); seed(db);
  db.prepare("INSERT INTO usdc_quotes (id,kind,ref_id,usd,amount_units,start_block,status,created_at) VALUES (2,'boost','usdc-8','5',?,100,'pending',?)")
    .run(String(AMT), new Date().toISOString());
  const out = await status(await onRequestPost({ env: envWith(D1), request: await req() }));
  assert.equal(out.http, 409);
  assert.match(out.body.error, /more than one pending quote/i);
  assert.equal(out.body.details.matches, 2);
  assert.equal(db.prepare("SELECT count(*) n FROM usdc_observations").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM usdc_quotes WHERE status='paid'").get().n, 0);
  db.close();
});
test("B37-obs expired pending quote is never paid by a late observation", async () => {
  const { D1, db } = newDb(); seed(db, { created: new Date(Date.now() - 2 * 3600e3).toISOString() });
  const out = await status(await onRequestPost({ env: envWith(D1), request: await req() }));
  assert.equal(out.http, 409);
  assert.equal(db.prepare("SELECT status,tx_hash FROM usdc_quotes WHERE id=1").get().status, "pending");
  assert.equal(db.prepare("SELECT count(*) n FROM usdc_observations").get().n, 0);
  db.close();
});
test("B37-obs non-integer / malformed fields => 400, nothing written", async () => {
  const { D1, db } = newDb(); seed(db);
  const e = envWith(D1);
  const cases = [
    { ...GOOD, logIndex: "3" }, { ...GOOD, logIndex: 3.5 },
    { ...GOOD, blockNumber: "150" }, { ...GOOD, blockNumber: 1.25 },
    { ...GOOD, txHash: TX.slice(0, 50) }, { ...GOOD, txHash: 123 },
    { ...GOOD, quoteAmountUnits: 5004991 }, { ...GOOD, quoteAmountUnits: "5004991.5" },
    { ...GOOD, quoteAmountUnits: "0" },
  ];
  for (const c of cases) {
    const out = await status(await onRequestPost({ env: e, request: await req(c) }));
    assert.equal(out.http, 400, JSON.stringify(c));
  }
  assert.equal(db.prepare("SELECT status FROM usdc_quotes WHERE id=1").get().status, "pending");
  assert.equal(db.prepare("SELECT count(*) n FROM usdc_observations").get().n, 0);
  db.close();
});

// ---------- paid once, replay refused, same activation path ----------
test("B37-obs valid observation pays boost once through shared activation; replay refused", async () => {
  const { D1, db } = newDb(); seed(db);
  const e = envWith(D1);
  const out = await status(await onRequestPost({ env: e, request: await req() }));
  assert.equal(out.http, 200);
  assert.equal(out.body.status, "paid");
  assert.equal(out.body.activated, true);
  assert.equal(out.body.quoteId, 1);
  assert.deepEqual(out.body.effects, ["btc_payments.paid", "applyBoostOnPaid"]);
  const q = db.prepare("SELECT status,tx_hash,log_index,sources FROM usdc_quotes WHERE id=1").get();
  assert.equal(q.status, "paid"); assert.equal(q.tx_hash, TX); assert.equal(q.log_index, 3);
  assert.equal(q.sources, "watcher-hmac");
  assert.equal(db.prepare("SELECT status FROM btc_payments WHERE id='usdc-7'").get().status, "paid");
  assert.ok(db.prepare("SELECT boosted_until FROM posts WHERE id=7").get().boosted_until);
  assert.equal(db.prepare("SELECT count(*) n FROM usdc_observations").get().n, 1);

  const again = await status(await onRequestPost({ env: e, request: await req() }));
  assert.equal(again.http, 200);
  assert.equal(again.body.replay, true);
  assert.equal(again.body.activated, false);
  assert.equal(again.body.status, "paid");
  assert.equal(db.prepare("SELECT count(*) n FROM usdc_observations").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM auto_release_alerts").get().n, 0);
  // A different transfer with the same amount must not re-pay the same quote.
  const other = await status(await onRequestPost({ env: e, request: await req({ ...GOOD, txHash: TX2 }) }));
  assert.equal(other.http, 409);
  db.close();
});
test("B37-obs ad quote uses alertAdPaid with exact integer units", async () => {
  const { D1, db } = newDb(); seed(db, { id: 9, kind: "ad", ref: "3", units: "99004864" });
  db.prepare("INSERT INTO ad_orders (id,placement,company,category,email,invoice_id,amount_usd,status) VALUES (3,'rectangle','Acme','cat','a@example.com','inv-3',99,'pending')").run();
  const body = { quoteAmountUnits: "99004864", txHash: TX, logIndex: 5, blockNumber: 200 };
  const out = await status(await onRequestPost({ env: envWith(D1), request: await req(body) }));
  assert.equal(out.http, 200);
  assert.deepEqual(out.body.effects, ["ad_orders.paid", "alertAdPaid"]);
  const line = db.prepare("SELECT line FROM auto_release_alerts").get().line;
  assert.match(line, /\$99\.004864/); // exact units, not a float
  assert.equal(db.prepare("SELECT status FROM ad_orders WHERE id=3").get().status, "paid");
  db.close();
});
test("B37-obs both checkPaid and observed share activatePaidQuote", async () => {
  const route = readFileSync(new URL("../functions/api/admin/usdc/observed.js", import.meta.url), "utf8");
  const act = readFileSync(new URL("../functions/lib/usdc/activate.js", import.meta.url), "utf8");
  assert.match(route, /import\s*\{\s*activatePaidQuote\s*\}/);
  assert.match(route, /activatePaidQuote\(env, row,/);
  assert.match(act, /return activatePaidQuote\(env, quote, result, deps\)/);
  // sanity: the shared function is callable with a paid verdict
  const { D1, db } = newDb(); seed(db);
  const r = await activatePaidQuote(envWith(D1),
    db.prepare("SELECT * FROM usdc_quotes WHERE id=1").get(),
    { status: "paid", txHash: TX, logIndex: 9, sources: ["test"] }, {});
  assert.equal(r.activated, true);
  db.close();
});

// ---------- admin listing + SQL discipline ----------
test("B37-obs admin lists observations newest first alongside quotes", async () => {
  const { D1, db } = newDb(); seed(db, { id: 2, units: "5004991" });
  db.prepare("INSERT INTO usdc_observations (quote_id,amount_units,tx_hash,log_index,block_number,created_at) VALUES (2,?,?,?,?,'2026-11-24T01:00:00Z')")
    .run(String(AMT), TX, 3, 150);
  db.prepare("INSERT INTO usdc_observations (quote_id,amount_units,tx_hash,log_index,block_number,created_at) VALUES (2,?,?,?,?,'2026-11-24T02:00:00Z')")
    .run(String(AMT), TX2, 4, 160);
  const r = await adminGet({ env: envWith(D1), request: new Request("https://example.com/api/admin/usdc", { headers: { "x-admin-secret": "offline-admin-secret" } }) });
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.observationCount, 2);
  assert.ok(j.observations[0].id > j.observations[1].id); // newest first
  assert.equal(j.observations[0].amountUnits, String(AMT));
  assert.ok(Array.isArray(j.expiredQuotes) && Array.isArray(j.paidQuotes));
  assert.equal((await adminGet({ env: envWith(D1), request: new Request("https://example.com/api/admin/usdc") })).status, 401);
  db.close();
});
test("B37-obs no SQL built by string concatenation or template literals", () => {
  for (const p of ["../functions/api/admin/usdc/observed.js", "../functions/lib/usdc/activate.js", "../functions/api/admin/usdc.js"]) {
    const src = readFileSync(new URL(p, import.meta.url), "utf8");
    // Every prepare() argument starts as a static string, never a template
    // literal or an expression extended with '+'.
    assert.equal(/prepare\(\s*[`']/.test(src), false, p + " template SQL");
    assert.equal(/prepare\(\s*"[^"]*"\s*\+/.test(src), false, p + " concatenated SQL");
    assert.equal(/prepare\(\s*[A-Za-z_$][\w$]*\s*\)/.test(src), false, p + " dynamic SQL variable");
    assert.ok(/prepare\(\s*"/.test(src), p + " must use static SQL strings");
  }
});
