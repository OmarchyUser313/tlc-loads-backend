// Generic factoring-link checks for a self-hosted board. No vendor host is required.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { onRequestGet } from "../functions/api/config.js";

const D = new URL("..", import.meta.url);
const read = (p) => readFileSync(new URL(p, D), "utf8");

async function cfg(env = {}) {
  const e = { ...env };
  if (e.FACTORING_URL && !e.FACTORING_ALLOWED_HOSTS) e.FACTORING_ALLOWED_HOSTS = "factor.example";
  const res = await onRequestGet({ env: e });
  return await res.json();
}

const GOOD = "https://factor.example/#/funding";

test("B40-1 factoringUrl is disabled when unset or empty", async () => {
  assert.equal((await cfg({})).factoringUrl, null);
  assert.equal((await cfg({ FACTORING_URL: "" })).factoringUrl, null);
  assert.equal((await cfg({ FACTORING_URL: "   " })).factoringUrl, null);
});

test("B40-2 an operator-allow-listed HTTPS URL is returned", async () => {
  assert.equal((await cfg({ FACTORING_URL: GOOD })).factoringUrl, GOOD);
  assert.equal((await cfg({ FACTORING_URL: " " + GOOD + " " })).factoringUrl, GOOD);
});

test("B40-3 wrong host, http, credentials, ports, query and look-alikes are rejected", async () => {
  const bad = [
    "https://www.factor.example/app",
    "https://app.factor.example/#/funding",
    "http://factor.example/#/funding",
    "https://factor.example.evil.test/",
    "https://factor.example:8443/app",
    "https://user:pass@factor.example/app",
    "https://factor.example/app?ref=abc",
    "javascript:alert(1)",
    "not a url",
  ];
  for (const value of bad) {
    assert.equal((await cfg({ FACTORING_URL: value })).factoringUrl, null, value);
  }
});

test("B40-4 existing config flags unchanged", async () => {
  const j = await cfg({ BTC_PROVIDER: "onchain", ESCROW_LIVE: "true", LND_MOCK: "true", USDC_BASE_ADDRESS: "0xabc" });
  assert.equal(j.usdcBase, true);
  assert.equal(j.escrowLive, true);
  assert.equal(j.escrowMock, true);
  assert.equal(j.btcProvider, "onchain");
  assert.deepEqual(j.usdPayLinks, { banner: null, rectangle: null });
});

test("B40-5 generic factoring mount is present in the public shell", () => {
  const html = read("public/index.html");
  assert.ok(html.includes('id="factoringMount"'));
  assert.ok(html.includes("We never ask for your COI, a factoring login, or banking details"));
});

test("B40-6 client builds a generic factoring card without a bundled brand asset", () => {
  const app = read("public/assets/app.js");
  const start = app.indexOf("function mountFactoring");
  const end = app.indexOf("// earlier revision:", start);
  const fn = app.slice(start, end);
  assert.ok(fn.includes('link.target = "_blank"'));
  assert.ok(fn.includes('link.rel = "noopener noreferrer"'));
  assert.ok(fn.includes('link.textContent = "Open factoring application"'));
  assert.ok(!fn.includes("calo-logo.png"));
  assert.equal(existsSync(new URL("public/assets/calo-logo.png", D)), false);
});

test("B40-7 example configuration uses placeholders, never a real database id", () => {
  const toml = read("wrangler.toml.example");
  assert.match(toml, /database_id = "<YOUR_D1_DATABASE_ID>"/);
  assert.doesNotMatch(toml, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  assert.match(toml, /FACTORING_ALLOWED_HOSTS/);
});
