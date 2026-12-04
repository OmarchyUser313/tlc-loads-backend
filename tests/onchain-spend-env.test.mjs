import test from "node:test";
import assert from "node:assert/strict";
import { fetchUtxos, broadcast } from "../functions/lib/btc/onchain-spend.js";

const ADDR = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const BASE = "https://explorer.example";

test("onchain env: fetchUtxos fails closed without MEMPOOL_API_URL", async () => {
  let calls = 0;
  await assert.rejects(
    () => fetchUtxos(ADDR, {}, async () => { calls++; return { ok: true, json: async () => [] }; }),
    /MEMPOOL_API_URL is not configured/
  );
  assert.equal(calls, 0);
});

test("onchain env: fetchUtxos uses the configured base", async () => {
  let seen = "";
  const out = await fetchUtxos(ADDR, { MEMPOOL_API_URL: BASE + "/" }, async (url) => {
    seen = url;
    return { ok: true, json: async () => [{ txid: "aa", vout: 1, value: 5000, scriptpubkey: "0014deadbeef" }] };
  });
  assert.equal(seen, BASE + "/api/address/" + encodeURIComponent(ADDR) + "/utxo");
  assert.deepEqual(out, [{ txid: "aa", vout: 1, amountSats: 5000, scriptPubKey: "0014deadbeef" }]);
});

test("onchain env: broadcast stays disabled by default and requires a key", async () => {
  let calls = 0;
  const noop = async () => { calls++; return { ok: true, text: async () => "tx" }; };
  assert.equal((await broadcast("00", {}, noop)).broadcast, false);
  assert.equal((await broadcast("00", { ONCHAIN_BROADCAST_ENABLED: "true" }, noop)).broadcast, false);
  assert.equal(calls, 0);
});

test("onchain env: broadcast fails closed without MEMPOOL_API_URL", async () => {
  let calls = 0;
  const env = { ONCHAIN_BROADCAST_ENABLED: "true", ESCROW_ONCHAIN_KEY: "00" };
  const out = await broadcast("00", env, async () => { calls++; return { ok: true, text: async () => "tx" }; });
  assert.deepEqual(out, { broadcast: false, reason: "MEMPOOL_API_URL is not configured" });
  assert.equal(calls, 0);
});

test("onchain env: broadcast uses the configured base only when all gates are explicit", async () => {
  let seen = "";
  const env = { ONCHAIN_BROADCAST_ENABLED: "true", ESCROW_ONCHAIN_KEY: "00", MEMPOOL_API_URL: BASE };
  const out = await broadcast("deadbeef", env, async (url, opts) => {
    seen = url;
    assert.equal(opts.method, "POST");
    assert.equal(opts.body, "deadbeef");
    return { ok: true, text: async () => "txid123" };
  });
  assert.equal(seen, BASE + "/api/tx");
  assert.deepEqual(out, { broadcast: true, status: undefined, txid: "txid123" });
});
