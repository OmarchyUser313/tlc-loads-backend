// Local end-to-end API checks against wrangler pages dev on :8788. No deploy, no money.
const BASE = "http://127.0.0.1:8788";
try { await fetch(BASE + "/api/config"); } catch { console.log("SKIP integration: local wrangler server not running"); process.exit(0); }
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log("PASS", name); }
  else { fail++; console.log("FAIL", name, extra === undefined ? "" : JSON.stringify(extra)); }
}
async function call(path, opts = {}, headers = {}) {
  const r = await fetch(BASE + path, { ...opts, headers: { "content-type": "application/json", ...headers } });
  let j; try { j = await r.json(); } catch { j = {}; }
  return { status: r.status, body: j };
}
const post = (body, headers) => call("/api/posts", { method: "POST", body: JSON.stringify(body) }, headers);
const base = { origin: "Detroit, MI", dest: "Nashville, TN", miles: 532, equipment: "Dry Van", weight: "38,000 lbs", rate: 1600, pickup_window: "Tomorrow · 08:00–14:00", poster_contact: "Test Poster", terms: "net30" };

const created = await post(base, { "cf-connecting-ip": "192.0.2.10" });
check("(a) POST /api/posts creates a load", created.status === 201 && created.body.ok, created);
const id = created.body.id;
const listA = await call("/api/posts", {}, { "cf-connecting-ip": "192.0.2.10" });
check("(a) GET /api/posts shows the load", listA.status === 200 && listA.body.posts.some((p) => p.id === id), listA.body.posts.length);
const listB = await call("/api/posts", {}, { "cf-connecting-ip": "198.51.100.44", "x-forwarded-for": "198.51.100.44" });
check("(b) a second, unrelated visitor sees the same post", listB.body.posts.some((p) => p.id === id), listB.body.posts.length);
const dup = await post(base, { "cf-connecting-ip": "192.0.2.10" });
check("(c) duplicate is rejected", dup.status === 409, dup);
const any = await post({ ...base, dest: "Anywhere, USA", rate: 1700, pickup_window: "Fri · 10:00" }, { "cf-connecting-ip": "192.0.2.11" });
check("(d) 'anywhere' destination is rejected", any.status === 400, any);
const low = await post({ ...base, rate: 99, pickup_window: "Sat · 10:00" }, { "cf-connecting-ip": "192.0.2.12" });
check("(e) rate below 100 is rejected", low.status === 400, low);

const noSecret = await call("/api/admin/posts/" + id, { method: "POST", body: JSON.stringify({ action: "remove" }) });
check("(f) admin remove without secret is 401", noSecret.status === 401, noSecret);
const removed = await call("/api/admin/posts/" + id, { method: "POST", body: JSON.stringify({ action: "remove" }) }, { "x-admin-secret": "local-test-secret" });
check("(f) admin remove with secret works", removed.status === 200 && removed.body.status === "removed", removed);
const afterRemove = await call("/api/posts");
check("(f) removed post is gone from the board", !afterRemove.body.posts.some((p) => p.id === id));
const restored = await call("/api/admin/posts/" + id, { method: "POST", body: JSON.stringify({ action: "restore" }) }, { "x-admin-secret": "local-test-secret" });
check("(f) admin restore works", restored.status === 200 && restored.body.status === "open", restored);

const rep = await call("/api/report", { method: "POST", body: JSON.stringify({ loadId: id, reason: "local test" }) });
const queue = await call("/api/admin/reports", {}, { "x-admin-secret": "local-test-secret" });
check("(g) report lands in the private queue", rep.status === 200 && queue.body.reports.some((r) => r.load_id === id), queue.body.reports.length);

const inv = await call("/api/btc/invoice", { method: "POST", body: JSON.stringify({ amountUsd: 10, memo: "local test" }) });
check("(h) demo BTC invoice created", inv.status === 201 && inv.body.provider === "demo" && /DEMONSTRATION/.test(inv.body.bolt11), inv);
const iid = inv.body.id;
const pend = await call("/api/btc/status/" + iid);
check("(h) demo invoice starts pending", pend.body.status === "pending", pend);
const settle = await call("/api/btc/demo-settle", { method: "POST", body: JSON.stringify({ id: iid }) });
const paid = await call("/api/btc/status/" + iid);
check("(h) demo settlement records paid in D1", settle.body.status === "paid" && paid.body.status === "paid", { settle, paid });
const ledger = await call("/api/admin/payments", {}, { "x-admin-secret": "local-test-secret" });
check("(h) every invoice/settlement is in the audit ledger", ledger.body.payments.some((p) => p.id === iid && p.status === "paid"), ledger.body.payments.length);

console.log("RESULT", { pass, fail });
process.exit(fail ? 1 : 0);
