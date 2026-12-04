// earlier revision/157 — fail-closed escrow copy, tested against the REAL public/index.html
// in a real browser. Scenarios:
//   1. btc_live                    -> approved LIVE copy everywhere
//   2. escrowLive:false (200)      -> all live surfaces downgraded, 0 forbidden strings
//   3. HTTP 500 JSON {ok:false}    -> fail-closed copy + disabled option text
//   4. HTTP 500 plain text         -> fail-closed copy + disabled option text
//   5. HTTP 200 {ok:false}         -> fail-closed copy + disabled option text
//   6. network abort               -> fail-closed copy + disabled option text
//   7. 390x844 overflow sweep      -> scrollWidth <= clientWidth/innerWidth on all views
//
// The page is served from public/ by a throwaway loopback server; /api/config
// is the only thing that changes between scenarios. No external network.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize } from 'node:path';
import os from 'node:os';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// B156_PUBLIC lets the same harness measure a parent build for before/after proof.
const PUBLIC = process.env.B156_PUBLIC || join(root, 'public');

const LIVE_CFG = {
  ok: true, btcProvider: 'btcpay', btcDemo: false, escrowLive: true,
  escrowMock: false, escrowCopyState: 'btc_live', expressPayoutEnabled: true,
  turnstileSiteKey: null, onchainAddress: null,
  usdPayLinks: { banner: null, rectangle: null }, factoringUrl: null, usdcBase: false
};
const NOT_LIVE_CFG = { ...LIVE_CFG, escrowLive: false, escrowCopyState: 'not_live' };

let MODE = 'live';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8'
};

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  if (u.pathname === '/api/config') {
    if (MODE === '500json') { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'internal' })); return; }
    if (MODE === '500text') { res.writeHead(500, { 'content-type': 'text/plain' }); res.end('config unavailable'); return; }
    if (MODE === 'okfalse') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, error: 'nope' })); return; }
    if (MODE === 'abort') { req.socket.destroy(); return; }
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(MODE === 'not_live' ? NOT_LIVE_CFG : LIVE_CFG));
    return;
  }
  if (u.pathname === '/api/posts') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true,"posts":[]}'); return; }
  if (u.pathname === '/api/btc/price') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true,"usdPerBtc":100000,"asOf":"2026-12-03T00:00:00Z","source":"https://price.example/api/v1/prices"}'); return; }
  if (u.pathname.startsWith('/api/')) { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"ok":false,"error":"not found"}'); return; }
  const rel = normalize(decodeURIComponent(u.pathname)).replace(/^([/\\])+/, '');
  const file = join(PUBLIC, rel || 'index.html');
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); res.end(); return; }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[join(file).slice(join(file).lastIndexOf('.'))] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  } catch (e) {
    res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found');
  }
});

function chromiumBin() {
  for (const p of ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) if (existsSync(p)) return p;
  return null;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function launch() {
  const bin = chromiumBin();
  assert.ok(bin, 'chromium binary required for the DOM test');
  const runtime = process.env.XDG_RUNTIME_DIR || '/tmp';
  const dir = join(runtime, 'b156-escrow-' + process.pid);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, 'tmp');
  mkdirSync(tmp, { recursive: true });
  const proc = spawn(bin, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
    '--user-data-dir=' + join(dir, 'profile'), 'about:blank'
  ], { env: { ...process.env, TMPDIR: tmp }, stdio: 'ignore' });
  const portFile = join(dir, 'profile', 'DevToolsActivePort');
  for (let i = 0; i < 200 && !existsSync(portFile); i++) await sleep(100);
  assert.ok(existsSync(portFile), 'DevToolsActivePort never appeared');
  const port = readFileSync(portFile, 'utf8').split('\n')[0].trim();
  return { proc, dir, port: Number(port) };
}

async function targets(port) {
  const r = await fetch(`http://127.0.0.1:${port}/json/list`);
  return r.json();
}

async function connect(url) {
  const ws = new WebSocket(url);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket error')), { once: true });
  });
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', ev => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    if (m.id && pending.has(m.id)) {
      const { res, rej } = pending.get(m.id); pending.delete(m.id);
      if (m.error) rej(new Error(m.method + ': ' + JSON.stringify(m.error))); else res(m.result || {});
    }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const mid = ++id; pending.set(mid, { res, rej });
    ws.send(JSON.stringify({ id: mid, method, params }));
  });
  return { ws, send };
}

async function evaluate(send, expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error('page eval failed: ' + (r.exceptionDetails.text || '') + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result?.value;
}

const SNAP = `(() => {
  const opt = document.querySelector('#fPay option[value="btc"]');
  const mount = document.getElementById('escrowLiveMount');
  const view = id => (document.getElementById(id) || {}).textContent || '';
  return {
    dataset: document.body.dataset.escrow,
    state: window.__ESCROW_COPY_STATE,
    elActive: window.__EL_ACTIVE,
    optDisabled: opt ? opt.disabled : null,
    optText: opt ? opt.textContent.trim() : null,
    payValue: (document.getElementById('fPay') || {}).value,
    mountHtml: mount ? mount.innerHTML : null,
    mountText: mount ? mount.textContent.trim() : null,
    surfaces: document.querySelectorAll('[data-escrow-surface]').length,
    bodyText: document.body.textContent,
    bodyInner: document.body.innerText,
    postText: view('view-post'),
    adsText: view('view-ads'),
    howText: view('view-how'),
    footerText: (document.querySelector('.footerline') || {}).textContent || '',
    v5errors: (window.__v5errors || []).slice()
  };
})()`;

const LIVE_REQUIRED = [/BTC escrow is live/, /funds are held by the LND node/i, /live \(hold invoice\)/i];
const LIVE_BANNED = [/Escrow is not live/i, /coming, not live/i, /DEMONSTRATION, COMING SOON/i, /not offered yet/i, /first load free/i, /\bLLC\b/, /the operator (?:is|as) a broker/i];
const CLOSED_BANNED = [/BTC escrow is live/i, /funds are held by the LND node/i, /Funds are held by the LND node/, /live \(hold invoice\)/i];

function hits(text, list) { return list.filter(re => re.test(text)).map(String); }

test('Brief156 fail-closed escrow copy DOM (live / not_live / config-error)', { timeout: 120000 }, async (t) => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const b = await launch();
  const list = await targets(b.port);
  const page = list.find(x => x.type === 'page');
  const { ws, send } = await connect(page.webSocketDebuggerUrl);
  t.after(async () => {
    await new Promise(r => { const to = setTimeout(r, 1000); ws.addEventListener('close', () => { clearTimeout(to); r(); }, { once: true }); try { ws.close(); } catch { clearTimeout(to); r(); } });
    try { b.proc.kill('SIGKILL'); } catch {}
    await new Promise(r => { const to = setTimeout(r, 2000); b.proc.on('exit', () => { clearTimeout(to); r(); }); if (b.proc.exitCode !== null) { clearTimeout(to); r(); } });
    rmSync(b.dir, { recursive: true, force: true });
    try { server.closeAllConnections(); } catch {}
    await new Promise(r => { const to = setTimeout(r, 2000); server.close(() => { clearTimeout(to); r(); }); });
  });
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setCacheDisabled', { cacheDisabled: true });

  async function load(mode, expectDataset) {
    MODE = mode;
    await send('Page.navigate', { url: `${base}/?scenario=${mode}&t=${Date.now()}` });
    const ok = await (async () => {
      for (let i = 0; i < 120; i++) {
        try {
          if (await evaluate(send, `document.readyState === 'complete' && document.body.dataset.escrow === '${expectDataset}'`)) return true;
        } catch {}
        await sleep(100);
      }
      return false;
    })();
    assert.ok(ok, `page never reached dataset.escrow=${expectDataset} for ${mode}`);
    await sleep(400);
    return evaluate(send, SNAP);
  }

  await t.test('btc_live keeps the approved LIVE copy', async () => {
    const s = await load('live', 'live');
    assert.equal(s.state, 'btc_live');
    assert.equal(s.elActive, true);
    assert.equal(s.surfaces, 7);
    assert.equal(s.optDisabled, false);
    assert.equal(s.optText, '⚡ BTC escrow — live (hold invoice)');
    for (const re of LIVE_REQUIRED) assert.ok(re.test(s.bodyText), 'live copy missing ' + re);
    assert.deepEqual(hits(s.bodyText, LIVE_BANNED), [], 'banned string in live mode');
    assert.match(s.mountText, /BTC escrow — live/);
    assert.ok(s.mountHtml.length > 0, 'live escrow panel must mount');
    assert.deepEqual(s.v5errors, []);
  });

  await t.test('escrowLive:false downgrades every static live surface', async () => {
    const s = await load('not_live', 'coming');
    assert.equal(s.state, 'not_live');
    assert.equal(s.elActive, false);
    assert.equal(s.optDisabled, true);
    assert.equal(s.optText, '⚡ BTC escrow — not live (Net-30 USD settles directly)');
    assert.equal(s.mountHtml, '', 'escrowLiveMount must be empty');
    for (const [name, text] of [['body', s.bodyText], ['innerText', s.bodyInner], ['post', s.postText], ['ads', s.adsText], ['how', s.howText], ['footer', s.footerText]]) {
      assert.deepEqual(hits(text, CLOSED_BANNED), [], 'forbidden live string in ' + name);
    }
    assert.match(s.postText, /BTC escrow is not live on this board/);
    assert.match(s.howText, /BTC escrow is not live/);
    assert.match(s.footerText, /BTC escrow is not live on this board/);
    // Deterministic two-way swap: the declared surfaces still exist and are safe.
    assert.equal(s.surfaces, 7);
    assert.deepEqual(s.v5errors, []);
  });

  function assertClosed(s, label) {
    assert.equal(s.state, 'not_live', label + ': state');
    assert.equal(s.elActive, false, label + ': __EL_ACTIVE');
    assert.equal(s.optDisabled, true, label + ': option must be disabled');
    assert.equal(s.optText, '⚡ BTC escrow — not live (Net-30 USD settles directly)', label + ': option text');
    assert.notEqual(s.payValue, 'btc', label + ': selector must not stay on btc');
    assert.equal(s.mountHtml, '', label + ': escrowLiveMount must be empty');
    for (const [name, text] of [['textContent', s.bodyText], ['innerText', s.bodyInner], ['post', s.postText], ['ads', s.adsText], ['how', s.howText], ['footer', s.footerText]]) {
      assert.deepEqual(hits(text, CLOSED_BANNED), [], label + ': forbidden live string in ' + name);
    }
    assert.equal(s.surfaces, 7, label + ': escrow surfaces');
    assert.deepEqual(s.v5errors, [], label + ': page errors');
  }

  for (const [mode, label] of [
    ['500json', 'HTTP 500 JSON {ok:false}'],
    ['500text', 'HTTP 500 plain text'],
    ['okfalse', 'HTTP 200 {ok:false}'],
    ['abort', 'network abort']
  ]) {
    await t.test('/api/config failure is fail-closed: ' + label, async () => {
      const s = await load(mode, 'coming');
      assertClosed(s, label);
    });
  }

  await t.test('390x844: no horizontal page overflow on any view (live + not_live)', async () => {
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const MEASURE = `(() => {
      const cw = document.documentElement.clientWidth;
      return { vw: innerWidth, cw, sw: document.documentElement.scrollWidth,
        body: document.body.scrollWidth, active: (document.querySelector('.view.active') || {}).id || null };
    })()`;
    const VIEWS = [['table', 'loads'], ['cards', 'loads'], ['map', 'loads'], ['post', 'post'], ['ads', 'ads'], ['how', 'how']];
    for (const [mode, ds] of [['live', 'live'], ['not_live', 'coming']]) {
      await load(mode, ds);
      for (const [view, tab] of VIEWS) {
        await evaluate(send, `(() => {
          const t = document.querySelector('[data-tab="${tab}"]'); if (t) t.click();
          const v = document.querySelector('[data-view="${view}"]'); if (v) v.click();
          return 1;
        })()`);
        await sleep(200);
        const m = await evaluate(send, MEASURE);
        assert.ok(m.sw <= m.cw, `${mode}/${view}: scrollWidth ${m.sw} > clientWidth ${m.cw}`);
        assert.ok(m.sw <= m.vw, `${mode}/${view}: scrollWidth ${m.sw} > innerWidth ${m.vw}`);
        assert.equal(m.body, m.cw, `${mode}/${view}: body scrollWidth ${m.body} != clientWidth ${m.cw}`);
      }
    }
    await send('Emulation.clearDeviceMetricsOverride');
  });
});
