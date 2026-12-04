import assert from "node:assert/strict";
import * as lightning from "../functions/lib/btc/lightning-rest.js";
import * as lnbits from "../functions/lib/btc/lnbits.js";
import * as onchain from "../functions/lib/btc/onchain.js";
import * as demo from "../functions/lib/btc/demo.js";
import { usdToSats } from "../functions/lib/btc/price.js";
import { verifyHmac } from "../functions/lib/btc/hmac.js";

function mockFetch(routes) {
  return async function (url, opts) {
    const key = Object.keys(routes).find((k) => url.indexOf(k) > -1);
    if (!key) throw new Error("unmocked URL " + url);
    const r = routes[key];
    return { ok: r.status ? r.status < 400 : true, status: r.status || 200, json: async () => r.body, text: async () => JSON.stringify(r.body) };
  };
}

let passed = 0;
function ok(name, fn) { return Promise.resolve().then(fn).then(() => { passed++; console.log("PASS", name); }); }

await ok("lightning-rest: create invoice", async () => {
  const f = mockFetch({ "/v1/invoices": { body: { payment_hash: "abc123", payment_request: "lnbc1abc" } } });
  const r = await lightning.createInvoice({ LIGHTNING_REST_URL: "https://lightning.example", LIGHTNING_REST_TOKEN: "t" }, { amountSats: 5000, memo: "TLC-1" }, f);
  assert.equal(r.hash, "abc123"); assert.equal(r.bolt11, "lnbc1abc"); assert.equal(r.amountSats, 5000);
});
await ok("lightning-rest: paid + expired paths", async () => {
  const paid = mockFetch({ "/v1/invoices/abc123": { body: { settled: true } } });
  assert.equal((await lightning.checkStatus({ LIGHTNING_REST_URL: "https://lightning.example" }, { hash: "abc123" }, paid)).status, "paid");
  const expired = mockFetch({ "/v1/invoices/abc123": { body: { expired: true } } });
  assert.equal((await lightning.checkStatus({ LIGHTNING_REST_URL: "https://lightning.example" }, { hash: "abc123" }, expired)).status, "expired");
  const pending = mockFetch({ "/v1/invoices/abc123": { body: {} } });
  assert.equal((await lightning.checkStatus({ LIGHTNING_REST_URL: "https://lightning.example" }, { hash: "abc123" }, pending)).status, "pending");
});
await ok("lnbits: create + paid + 404 expired", async () => {
  const f = mockFetch({ "/api/v1/payments": { body: { payment_hash: "h1", payment_request: "lnbc1h1" } } });
  const r = await lnbits.createInvoice({ LNBITS_URL: "https://ln.example", INVOICE_KEY: "k" }, { amountSats: 1200 }, f);
  assert.equal(r.hash, "h1"); assert.equal(r.bolt11, "lnbc1h1");
  const paid = mockFetch({ "/api/v1/payments/h1": { body: { paid: true, timestamp: 1700000000 } } });
  assert.equal((await lnbits.checkStatus({ LNBITS_URL: "https://ln.example" }, { hash: "h1" }, paid)).status, "paid");
  const gone = mockFetch({ "/api/v1/payments/h1": { status: 404, body: {} } });
  assert.equal((await lnbits.checkStatus({ LNBITS_URL: "https://ln.example" }, { hash: "h1" }, gone)).status, "expired");
});
const FIXTURE = "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2";
function txFixture(confirmed, height, tipHeight) {
  const matching = { txid: "fixturetx", vout: [{ scriptpubkey_address: FIXTURE, value: 5000 }], status: confirmed ? { confirmed: true, block_height: height } : { confirmed: false } };
  const tip = tipHeight === undefined ? height + 2 : tipHeight;
  const tipTx = confirmed ? { txid: "laterblock", vout: [], status: { confirmed: true, block_height: tip } } : null;
  return tipTx ? [tipTx, matching] : [matching];
}
await ok("onchain fixture: 3 conf default, unconfirmed stays pending", async () => {
  const env = { ONCHAIN_ADDRESS: FIXTURE, MEMPOOL_API_URL: "https://mempool.example" };
  assert.equal(onchain.requiredConfirmations(env), 3);
  const pending = mockFetch({ "/address/": { body: txFixture(false, 100) } });
  assert.equal((await onchain.checkStatus(env, { amountSats: 5000 }, pending)).status, "pending");
  const one = mockFetch({ "/address/": { body: txFixture(true, 100, 100) } });
  const low = await onchain.checkStatus(env, { amountSats: 5000 }, one);
  assert.equal(low.status, "paid"); assert.equal(low.confirmations, 1);
});
await ok("onchain fixture: confirmed threshold and test mode", async () => {
  const env = { ONCHAIN_ADDRESS: FIXTURE, MEMPOOL_API_URL: "https://mempool.example" };
  const deep = mockFetch({ "/address/": { body: txFixture(true, 98) } });
  const r = await onchain.checkStatus(env, { amountSats: 5000 }, deep);
  assert.equal(r.status, "confirmed"); assert.equal(r.txid, "fixturetx"); assert.equal(r.confirmations, 3);
  const testEnv = { ONCHAIN_ADDRESS: FIXTURE, MEMPOOL_API_URL: "https://mempool.example", ONCHAIN_TEST_MODE: "true" };
  const one = mockFetch({ "/address/": { body: txFixture(true, 100) } });
  assert.equal((await onchain.checkStatus(testEnv, { amountSats: 5000 }, one)).status, "confirmed");
});
await ok("onchain: amount mismatch ignored", async () => {
  const env = { ONCHAIN_ADDRESS: FIXTURE, MEMPOOL_API_URL: "https://mempool.example" };
  const f = mockFetch({ "/address/": { body: txFixture(true, 90) } });
  assert.equal((await onchain.checkStatus(env, { amountSats: 4999 }, f)).status, "pending");
});
await ok("demo: invoice is clearly labelled and never settles by itself", async () => {
  const inv = await demo.createInvoice({}, { amountSats: 1000 });
  assert.equal(inv.demo, true); assert.match(inv.bolt11, /DEMONSTRATION/);
  assert.equal((await demo.checkStatus()).status, "pending");
});
await ok("price: sats conversion", async () => {
  assert.equal(usdToSats(970, 97000), 1000000);
});
await ok("hmac: valid signature accepted, wrong rejected", async () => {
  const secret = "s";
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("body")))).map((b) => b.toString(16).padStart(2, "0")).join("");
  assert.equal(await verifyHmac(secret, "body", sig), true);
  assert.equal(await verifyHmac(secret, "body", "deadbeef"), false);
});
console.log("ALL PASS:", passed);
