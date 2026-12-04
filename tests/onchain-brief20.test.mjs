// earlier revision — offline unit tests for the on-chain payout path.
// NO network, NO broadcast, NO key generation. The only scalar used is the
// published secp256k1 generator scalar (=1), a public curve test vector.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as M from "../functions/lib/btc/onchain-spend.js";

const SNAP = path.join(path.dirname(import.meta.filename), "..");
const ONE = M.fromHex("00".repeat(31) + "01");
const ADDR = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const PKH = "751e76e8199196d454941c45d1b3a323f1433bd6";
const SCRIPT = M.toHex(M.p2wpkhScript(ADDR));

function dbEnv(extra = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(fs.readFileSync(path.join(SNAP, "schema.sql"), "utf8"));
  const stmt = (sql, args) => {
    const run = () => { const s = sqlite.prepare(sql); return /^\s*(SELECT|PRAGMA)/i.test(sql) ? s.all(...args) : s.run(...args); };
    return { async run() { const r = run(); return { meta: { changes: r.changes, last_row_id: Number(r.lastInsertRowid) } }; },
      async first() { return run()[0] || null; }, async all() { return { results: run() }; } };
  };
  const DB = { prepare(sql) { const b = stmt(sql, []); return { bind(...a) { return stmt(sql, a); }, run: b.run, first: b.first, all: b.all }; } };
  return { sqlite, env: { DB, ADMIN_SECRET: "x", ESCROW_ONCHAIN_KEY: M.toHex(ONE),
    ONCHAIN_RELEASE_ENABLED: "true", ...extra } };
}

test("published crypto vectors match (HASH160, pubkey, bech32)", async () => {
  assert.equal(M.toHex(M.ripemd160(new Uint8Array(0))), "9c1185a5c5e9fc54612808977ee8f548b2258d31");
  assert.equal(M.toHex(await M.hash160(new Uint8Array(0))), "b472a266d0bd89c13706a4132ccfb16f7c3b9fcb");
  assert.equal(M.toHex(M.privToPub(ONE)), "0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
  assert.equal(M.toHex(M.p2wpkhScript(ADDR)), "0014" + PKH);
});

test("ECDSA signature verifies under Node/OpenSSL (independent)", async () => {
  const msg = "earlier revision independent signature check";
  const h = await M.sha256(new TextEncoder().encode(msg));
  const rs = await M.signEcdsa(h, ONE);
  const pubU = M.privToPub(ONE, false);
  const jwk = { kty: "EC", crv: "secp256k1", d: Buffer.from(ONE).toString("base64url"),
    x: Buffer.from(pubU.slice(1, 33)).toString("base64url"), y: Buffer.from(pubU.slice(33, 65)).toString("base64url") };
  const pubKey = crypto.createPublicKey(crypto.createPrivateKey({ key: jwk, format: "jwk" }));
  const strip = (b) => { let i = 0; while (i < b.length - 1 && b[i] === 0) i++; return b.slice(i); };
  const r = strip(rs.slice(0, 32)), s = strip(rs.slice(32, 64));
  const pr = (r[0] & 0x80) ? Buffer.concat([Buffer.from([0]), Buffer.from(r)]) : Buffer.from(r);
  const ps = (s[0] & 0x80) ? Buffer.concat([Buffer.from([0]), Buffer.from(s)]) : Buffer.from(s);
  const body = Buffer.concat([Buffer.from([0x02, pr.length]), pr, Buffer.from([0x02, ps.length]), ps]);
  const der = Buffer.concat([Buffer.from([0x30, body.length]), body]);
  assert.equal(crypto.verify("sha256", Buffer.from(msg), pubKey, der), true);
});

test("keyFromEnv fails CLOSED when key absent", async () => {
  const { env } = dbEnv({ ESCROW_ONCHAIN_KEY: "" });
  await assert.rejects(() => M.keyFromEnv(env), /not configured/);
});

test("buildSignedPayout builds+sings offline, never broadcasts", async () => {
  let calls = 0;
  const orig = globalThis.fetch;
  globalThis.fetch = async () => { calls++; throw new Error("network used"); };
  try {
    const built = await M.buildSignedPayout({
      utxos: [{ txid: "11".repeat(32), vout: 0, amountSats: 200000, scriptPubKey: SCRIPT }],
      carrierAddress: ADDR, carrierSats: 100000, depositReturnAddress: ADDR, depositReturnSats: 80000,
      changeAddress: ADDR, feeRateSatsPerVb: 2, keyBytes: ONE,
    });
    assert.equal(calls, 0);
    assert.match(built.rawHex, /^020000000001/);
    assert.match(built.txid, /^[0-9a-f]{64}$/);
    assert.ok(built.feeSats > 0);
    assert.equal(built.changeSats, 200000 - 100000 - 80000 - built.feeSats);
  } finally { globalThis.fetch = orig; }
});

test("broadcast is gated OFF by default", async () => {
  let calls = 0;
  const orig = globalThis.fetch;
  globalThis.fetch = async () => { calls++; throw new Error("broadcast attempted"); };
  try {
    const r = await M.broadcast("00", { ESCROW_ONCHAIN_KEY: M.toHex(ONE) });
    assert.equal(r.broadcast, false);
    assert.equal(calls, 0);
  } finally { globalThis.fetch = orig; }
});

test("gate: P2WPKH address validation rejects junk", () => {
  assert.throws(() => M.p2wpkhScript("not-an-address"));
});
