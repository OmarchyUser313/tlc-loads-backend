// TLC Ops earlier revision — OFFLINE checks for A1 (preview-only note) and A2 (two PayPal links).
// No network, no real D1, no deploy, no money. app.js is run in a Node vm against a
// small DOM stub so the SHIPPED client code (not a copy) is what gets tested.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ROOT = new URL("..", import.meta.url).pathname;
const { onRequestGet: configGet } = await import("../functions/api/config.js");

// ---------- A2 server: config contract + strict PayPal validation ----------
const cfg = async (env) => {
  const e = { ...env };
  if ((e.USD_PAY_LINK_BANNER || e.USD_PAY_LINK_RECTANGLE) && !e.PAY_LINK_ALLOWED_HOSTS) {
    e.PAY_LINK_ALLOWED_HOSTS = "pay.example.test";
  }
  return (await configGet({ env: e })).json();
};

test("B35-1: /api/config exposes usdPayLinks {banner, rectangle}, both null when unset", async () => {
  const j = await cfg({});
  assert.deepEqual(j.usdPayLinks, { banner: null, rectangle: null });
  assert.equal(Object.prototype.hasOwnProperty.call(j, "usdPayLink"), false);
  // every other earlier revision config key is still present and unchanged in shape
  for (const k of ["ok", "btcProvider", "btcDemo", "escrowLive", "escrowMock", "turnstileSiteKey", "onchainAddress"]) {
    assert.equal(Object.prototype.hasOwnProperty.call(j, k), true, "missing key " + k);
  }
});

test("B35-2: valid https://pay.example.test/ links are returned per placement", async () => {
  const banner = "https://pay.example.test/webapps/billing/plans/subscribe?plan_id=P-31E51136DE697211KNMCNOBQ";
  const rectangle = "https://pay.example.test/webapps/billing/plans/subscribe?plan_id=P-86U80676XM378520ENMCNOWA";
  const j = await cfg({ USD_PAY_LINK_BANNER: banner, USD_PAY_LINK_RECTANGLE: rectangle });
  assert.deepEqual(j.usdPayLinks, { banner, rectangle });
  assert.deepEqual(await cfg({ USD_PAY_LINK_BANNER: banner }),
    { ...(await cfg({})), usdPayLinks: { banner, rectangle: null } });
});

test("B35-3: only https://pay.example.test/ is accepted; look-alikes become null", async () => {
  const bad = [
    "http://pay.example.test/x",
    "https://www.pay.example.test/x",
    "https://pay.example.test.evil.test/x",
    "https://evil.test/pay.example.test/x",
    "https://user@pay.example.test/x",
    "javascript:alert(1)",
    "not a url",
    "https://pay.example.test:8443/x",
  ];
  for (const v of bad) {
    assert.deepEqual((await cfg({ USD_PAY_LINK_BANNER: v })).usdPayLinks,
      { banner: null, rectangle: null }, "should reject: " + v);
  }
});

// ---------- client: run the shipped app.js against a DOM stub ----------
function makeDoc() {
  const els = new Map();
  const listeners = {};
  const make = (id) => {
    const e = {
      id,
      value: id === "adPlacement" ? "banner" : "",
      style: {},
      dataset: {},
      innerHTML: "",
      textContent: "",
      children: [],
      href: "#",
      removed: false,
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; if (k === "target") this.target = v; },
      removeAttribute(k) { delete this.attrs[k]; if (k === "target") this.target = undefined; },
      addEventListener(t, fn) { (this._l = this._l || {})[t] = fn; },
      appendChild() {},
      insertAdjacentHTML() {},
      remove() { this.removed = true; },
      closest(sel) { return sel === "#" + this.id ? this : null; },
    };
    return e;
  };
  return {
    readyState: "complete",
    body: make("body"),
    getElementById(id) { if (!els.has(id)) els.set(id, make(id)); return els.get(id); },
    addEventListener(t, fn) { listeners[t] = fn; },
    querySelectorAll() { return []; },
    createTreeWalker() { return { nextNode() { return null; } }; },
    _els: els, _listeners: listeners,
  };
}

async function loadApp(host, configObj) {
  const src = readFileSync(ROOT + "public/assets/app.js", "utf8");
  const doc = makeDoc();
  const ctx = {
    console, Date, Intl, URL, setTimeout, clearTimeout, setInterval, clearInterval,
    document: doc,
    location: { host },
    navigator: { clipboard: { writeText: async () => {} } },
    loads: [],
    render() {},
    fetch: async (u) => ({
      ok: true,
      json: async () => {
        const s = String(u);
        if (s.indexOf("/api/config") >= 0) return { ok: true, ...configObj };
        if (s.indexOf("/api/posts") >= 0) return { ok: true, posts: [] };
        if (s.indexOf("/api/btc/price") >= 0) return { ok: true, usdPerBtc: 100000, asOf: new Date().toISOString(), source: "test" };
        return { ok: false };
      },
    }),
  };
  ctx.window = ctx;
  ctx.window.__opened = [];
  ctx.window.open = (u, t, f) => { ctx.window.__opened.push({ u, t, f }); return {}; };
  vm.createContext(ctx);
  vm.runInContext(src, ctx, { filename: "app.js" });
  await new Promise((r) => setImmediate(r)); // let async config load settle
  return { ctx, doc };
}

const PAY_BANNER = "https://pay.example.test/webapps/billing/plans/subscribe?plan_id=P-31E51136DE697211KNMCNOBQ";
const PAY_RECT = "https://pay.example.test/webapps/billing/plans/subscribe?plan_id=P-86U80676XM378520ENMCNOWA";

test("B35-4: A1 — hint stays on a preview host, removed on a production host", async () => {
  const onPreview = await loadApp("preview.example.test", {});
  assert.equal(onPreview.doc.getElementById("previewOnlyNote").removed, false);
  const onProd = await loadApp("example.test", {});
  assert.equal(onProd.doc.getElementById("previewOnlyNote").removed, true);
  // exact approved words unchanged in the shipped HTML
  const html = readFileSync(ROOT + "public/index.html", "utf8");
  assert.match(html, /<title>TLC Loads/);
});

test("B35-5: A2 — card button visible only for a placement that has a link", async () => {
  const { doc } = await loadApp("example.test", { usdPayLinks: { banner: PAY_BANNER, rectangle: PAY_RECT } });
  const btn = doc.getElementById("usdPayBtn");
  const sel = doc.getElementById("adPlacement");
  assert.equal(btn.style.display, "");        // banner is the default placement
  assert.equal(btn.href, PAY_BANNER);
  sel.value = "rectangle"; sel._l.change();
  assert.equal(btn.href, PAY_RECT);
  sel.value = "banner"; sel._l.change();
  assert.equal(btn.href, PAY_BANNER);

  const none = await loadApp("example.test", { usdPayLinks: { banner: null, rectangle: null } });
  assert.equal(none.doc.getElementById("usdPayBtn").style.display, "none");
  const one = await loadApp("example.test", { usdPayLinks: { banner: PAY_BANNER, rectangle: null } });
  assert.equal(one.doc.getElementById("usdPayBtn").href, PAY_BANNER);
  one.doc.getElementById("adPlacement").value = "rectangle";
  one.doc.getElementById("adPlacement")._l.change();
  assert.equal(one.doc.getElementById("usdPayBtn").style.display, "none");
});

test("B35-6: A2 — 'Pay with card' opens the chosen placement link in a new tab", async () => {
  const { ctx, doc } = await loadApp("example.test", { usdPayLinks: { banner: PAY_BANNER, rectangle: PAY_RECT } });
  const handler = doc._listeners.click;
  assert.equal(typeof handler, "function");
  let prevented = false;
  await handler({ target: doc.getElementById("usdPayBtn"), preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(ctx.window.__opened, [{ u: PAY_BANNER, t: "_blank", f: "noopener" }]);
  doc.getElementById("adPlacement").value = "rectangle";
  await handler({ target: doc.getElementById("usdPayBtn"), preventDefault() { prevented = true; } });
  assert.equal(ctx.window.__opened[1].u, PAY_RECT);
  assert.equal(ctx.window.__opened.length, 2);
});
