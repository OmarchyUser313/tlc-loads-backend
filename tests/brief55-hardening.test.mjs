import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const TREE = resolve(import.meta.dirname, "..");
const read = (p) => readFileSync(join(TREE, p), "utf8");

test("example configuration is placeholders only", () => {
  const toml = read("wrangler.toml.example");
  assert.match(toml, /database_id = "<YOUR_D1_DATABASE_ID>"/);
  assert.match(toml, /binding = "DB"/);
  assert.match(toml, /FACTORING_ALLOWED_HOSTS/);
  assert.doesNotMatch(toml, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  assert.doesNotMatch(toml, /^\s*(ADMIN_SECRET|TURNSTILE_SECRET|LND_MACAROON)\s*=/m);
});

test("route-cache migration is additive", () => {
  const sql = read("migrations/0014_route_cache.sql");
  const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
  assert.doesNotMatch(code, /\b(DROP|DELETE|UPDATE|TRUNCATE)\b/i);
  assert.match(sql, /route_cache|route/i);
});

test("service worker is v6 and never caches /api/*", () => {
  const sw = read("public/sw.js");
  assert.match(sw, /CACHE_VERSION = 'tlc-shell-v6'/);
  assert.match(sw, /url\.pathname\.indexOf\('\/api\/'\) === 0/);
  assert.doesNotMatch(sw, /calo-logo/);
});
