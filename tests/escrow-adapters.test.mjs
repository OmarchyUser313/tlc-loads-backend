import assert from "node:assert/strict";
import * as btcpay from "../functions/lib/btc/btcpay.js";
import * as lnd from "../functions/escrow/lnd.js";

let pass = 0;
function ok(name, fn) { return Promise.resolve().then(fn).then(() => { pass++; console.log("PASS", name); }); }
function mockFetch(routes) {
  return async function (url, opts) {
    const key = Object.keys(routes).find((k) => url.indexOf(k) > -1);
    if (!key) throw new Error("unmocked URL " + url);
    const r = routes[key];
    return { ok: r.status ? r.status < 400 : true, status: r.status || 200, json: async () => r.body };
  };
}

const envBtc = { BTCPAY_URL: "https://btcpay.example", BTCPAY_STORE_ID: "store1", BTCPAY_API_KEY: "k", BTCPAY_WEBHOOK_SECRET: "secret" };

await ok("btcpay: create normal invoice with orderId metadata", async () => {
  let sent;
  const f = mockFetch({ "/api/v1/stores/store1/invoices": { body: { id: "INV1", checkoutLink: "https://btcpay.example/i/INV1" } } });
  const wrapped = async (u, o) => { sent = o; return f(u, o); };
  const r = await btcpay.createInvoice(envBtc, { amountSats: 12345, loadId: 42 }, wrapped);
  assert.equal(r.id, "INV1"); assert.match(r.checkoutLink, /INV1/);
  const body = JSON.parse(sent.body);
  assert.equal(body.metadata.orderId, "42"); assert.equal(body.currency, "SATS");
  assert.equal(body.amount, "12345"); assert.equal(r.amountSats, 12345);
});
await ok("btcpay: status maps InvoiceSettled / Processing / Invalid", async () => {
  const settled = mockFetch({ "/invoices/INV1": { body: { status: "InvoiceSettled" } } });
  assert.equal((await btcpay.getStatus(envBtc, "INV1", settled)).status, "paid");
  const proc = mockFetch({ "/invoices/INV1": { body: { status: "InvoiceProcessing" } } });
  assert.equal((await btcpay.getStatus(envBtc, "INV1", proc)).status, "pending");
  const invalid = mockFetch({ "/invoices/INV1": { body: { status: "Invalid" } } });
  assert.equal((await btcpay.getStatus(envBtc, "INV1", invalid)).status, "expired");
});
await ok("btcpay: valid HMAC over RAW bytes accepted", async () => {
  const raw = '{"type":"InvoiceSettled","invoiceId":"INV1"}';
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)))).map((b) => b.toString(16).padStart(2, "0")).join("");
  const req = new Request("https://x/webhook", { method: "POST", headers: { "BTCPay-Sig": "sha256=" + sig }, body: raw });
  const r = await btcpay.verifyWebhook(envBtc, req);
  assert.equal(r.ok, true); assert.equal(r.verified, true); assert.equal(r.payload.invoiceId, "INV1");
});
await ok("btcpay: invalid signature rejected without parsing", async () => {
  const req = new Request("https://x/webhook", { method: "POST", headers: { "BTCPay-Sig": "sha256=deadbeef" }, body: '{"type":"InvoiceSettled"}' });
  const r = await btcpay.verifyWebhook(envBtc, req);
  assert.equal(r.ok, false);
});
await ok("btcpay: missing secret refuses webhook", async () => {
  const req = new Request("https://x/webhook", { method: "POST", body: "{}" });
  const r = await btcpay.verifyWebhook({}, req);
  assert.equal(r.ok, false); assert.equal(r.poll, true);
});
const envLnd = { LND_REST_URL: "https://node.example", LND_MACAROON: "aabbcc" };
await ok("lnd: hold invoice sends hash (SHA256 of preimage), never preimage", async () => {
  let sent;
  const f = mockFetch({ "/v2/invoices/hodl": { body: { payment_request: "lnbcHODL", add_index: "7" } } });
  const wrapped = async (u, o) => { sent = o; return f(u, o); };
  const preimage = "00".repeat(32);
  const r = await lnd.createHold(envLnd, { amountSats: 5000, preimageHex: preimage, memo: "TLC-1", cltvExpiry: 144 }, wrapped);
  const body = JSON.parse(sent.body);
  assert.equal(body.value, 5000); assert.equal(body.cltv_expiry, 144);
  assert.equal(body.hash, r.paymentHash);
  assert.ok(JSON.stringify(body).indexOf(preimage) === -1);
  assert.equal(sent.headers["Grpc-Metadata-Macaroon"], "aabbcc");
  assert.equal(r.bolt11, "lnbcHODL");
});
await ok("lnd: settle needs preimage; cancel needs hash", async () => {
  let settleBody, cancelBody;
  const fs = async (u, o) => { settleBody = o; return { ok: true, status: 200, json: async () => ({}) }; };
  const fc = async (u, o) => { cancelBody = o; return { ok: true, status: 200, json: async () => ({}) }; };
  await lnd.settle(envLnd, { preimageHex: "11".repeat(32), paymentHash: "hash" }, fs);
  await lnd.cancel(envLnd, { paymentHash: "hash" }, fc);
  assert.ok(JSON.parse(settleBody.body).preimage);
  assert.equal(JSON.parse(cancelBody.body).payment_hash, "hash");
  assert.ok(!("payment_hash" in JSON.parse(settleBody.body)));
});
await ok("lnd: lookup maps ACCEPTED to funded and SETTLED to released (canonical)", async () => {
  const accepted = mockFetch({ "/v2/invoices/lookup": { body: { state: "ACCEPTED", value: "5000" } } });
  assert.equal((await lnd.lookup(envLnd, { paymentHash: "h" }, accepted)).status, "funded");
  const settled = mockFetch({ "/v2/invoices/lookup": { body: { state: "SETTLED", settle_index: "3" } } });
  assert.equal((await lnd.lookup(envLnd, { paymentHash: "h" }, settled)).status, "released");
});
await ok("lnd mock: state mapping created/funded/released/disputed", async () => {
  const env = { LND_MOCK: "true" };
  assert.equal((await lnd.lookup(env, { state: "created" })).lndState, "OPEN");
  assert.equal((await lnd.lookup(env, { state: "funded" })).lndState, "ACCEPTED");
  assert.equal((await lnd.lookup(env, { state: "released" })).lndState, "SETTLED");
  assert.equal((await lnd.lookup(env, { state: "disputed" })).lndState, "ACCEPTED");
  const r = await lnd.createHold(env, { amountSats: 100 });
  assert.equal(r.mock, true); assert.equal(r.preimageHex.length, 64);
});
console.log("ALL PASS:", pass);
