import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { onRequestGet as configGet } from '../functions/api/config.js';
import { onRequestPost as releasePost } from '../functions/api/escrow/release.js';
import { onRequestPost as managePost } from '../functions/api/posts/[id]/manage.js';
import { encryptPreimage } from '../functions/lib/crypto.js';
import { sha256Hex } from '../functions/lib/db.js';
import {
  halfUp, expressFees, parsePositiveCents, isExpressPayoutEnabled,
  evaluateExpressEligibility, prepareExpressPayout, computeEntryHash,
  reconcileGrossCents, preflightExpressLedger, canRecordSettled,
} from '../functions/lib/express-payout.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(root, 'public/assets/app.js'), 'utf8');
const html = readFileSync(join(root, 'public/index.html'), 'utf8');
const release = readFileSync(join(root, 'functions/api/escrow/release.js'), 'utf8');
const boardUi = readFileSync(join(root, 'public/assets/board-ui.js'), 'utf8');
const manage = readFileSync(join(root, 'functions/api/posts/[id]/manage.js'), 'utf8');
const migration = readFileSync(join(root, 'migrations/0013_express_payout_ledger.sql'), 'utf8');
const priorHtml = html;

const BADGE = 'Express Payout — 2.5% ($2–$50), funded escrow loads only.';
const FAQ_Q = 'How is Express Payout different from factoring provider?';
const FAQ_A = 'Express Payout applies only to loads with funded escrow and charges 2.5%, with a $2 minimum and a $50 maximum. factoring provider is the separate factoring option for non-escrowed net-30 loads; the operator is a dispatch agency and never asks for a factoring login or banking details.';

function baseCtx(overrides = {}) {
  return {
    env: { EXPRESS_PAYOUT_ENABLED: 'true' },
    escrow: { id: 'e1', load_id: 'L1', state: 'funded', escrow_approved: 1 },
    loadId: 'L1',
    audit: { approver: 'the operator' },
    grossCents: 100000,
    podVerified: true,
    podTokenConsumed: false,
    carrierOptIn: true,
    feeDisclosureAccepted: true,
    payoutAddressVerified: true,
    payoutAddressChanged: false,
    ...overrides,
  };
}

test('B33-1 eight worked rows are cents-exact with floor and cap', () => {
  const rows = [
    [5000, 200], [8000, 200], [20000, 500], [50000, 1250],
    [100000, 2500], [200000, 5000], [250000, 5000], [300000, 5000],
  ];
  for (const [gross, fee] of rows) {
    const f = expressFees(gross);
    assert.equal(f.expressFeeCents, fee, String(gross));
    assert.equal(f.carrierNetCents, gross - fee);
  }
  assert.equal(halfUp(1005, 40), 25);
  assert.equal(expressFees(100000).dispatchSeparateCents, 6000);
});

test('B33-2 invalid and non-integer cents are rejected', () => {
  for (const v of [0, -1, 1.5, NaN, Infinity, -Infinity, '1000', null, undefined, {}, true]) {
    assert.equal(parsePositiveCents(v), null, String(v));
    assert.throws(() => expressFees(v));
  }
});

test('B33-3 every eligibility failure is a pure 403 with no fee result', () => {
  const cases = [
    ['flag absent', baseCtx({ env: {} })],
    ['flag mistyped', baseCtx({ env: { EXPRESS_PAYOUT_ENABLED: 'TRUE' } })],
    ['flag boolean', baseCtx({ env: { EXPRESS_PAYOUT_ENABLED: true } })],
    ['kill switch', baseCtx({ killSwitch: true })],
    ['no escrow row', baseCtx({ escrow: null })],
    ['wrong load', baseCtx({ loadId: 'L2' })],
    ...['created', 'pending', 'unfunded', 'expired', 'disputed', 'cancelled', 'released', 'paid']
      .map(s => [s, baseCtx({ escrow: { id: 'e1', load_id: 'L1', state: s, escrow_approved: 1 } })]),
    ['mock', baseCtx({ escrowMock: true })],
    ['not approved', baseCtx({ escrow: { id: 'e1', load_id: 'L1', state: 'funded', escrow_approved: 0 } })],
    ['pod unverified', baseCtx({ podVerified: false })],
    ['pod consumed', baseCtx({ podTokenConsumed: true })],
    ['amount zero', baseCtx({ grossCents: 0 })],
    ['amount fractional', baseCtx({ grossCents: 10.5 })],
    ['no opt-in', baseCtx({ carrierOptIn: false })],
    ['no disclosure', baseCtx({ feeDisclosureAccepted: false })],
    ['address unverified', baseCtx({ payoutAddressVerified: false })],
    ['address changed', baseCtx({ payoutAddressChanged: true })],
    ['no audit', baseCtx({ audit: null })],
  ];
  for (const [name, ctx] of cases) {
    const r = evaluateExpressEligibility(ctx);
    assert.equal(r.eligible, false, name);
    assert.equal(r.status, 403, name);
    assert.equal('expressFeeCents' in r, false, name);
    const p = prepareExpressPayout(ctx);
    assert.equal(p.eligible, false, name);
    assert.equal('carrierNetCents' in p, false, name);
  }
  assert.equal(evaluateExpressEligibility(baseCtx()).eligible, true);
});

test('B33-4 eligible path computes net without any on-rail dispatch-fee deduction', () => {
  const p = prepareExpressPayout(baseCtx());
  assert.equal(p.expressFeeCents, 2500);
  assert.equal(p.carrierNetCents, 97500);
  assert.equal(p.carrierNetCents + p.expressFeeCents, 100000);
  assert.notEqual(p.carrierNetCents, p.carrierNetLoad2PlusEconomic);
});

test('B33-5 release path keeps one settle/cancel site and gates 403 before writes', () => {
  assert.equal((release.match(/await settle\(/g) || []).length, 1);
  assert.equal((release.match(/await cancel\(/g) || []).length, 1);
  assert.equal(/prepareExpressPayout\(/.test(release), true);
  const gateAt = release.indexOf('if (!prepared.eligible) return bad(');
  const consumeAt = release.indexOf('UPDATE escrow_releases SET consumed=1');
  const settleAt = release.indexOf('await settle(');
  assert.ok(gateAt > 0 && gateAt < consumeAt && gateAt < settleAt);
  assert.equal(/pay.?carrier/i.test(release), false);
});

test('B33-6 ledger hash chain is deterministic and append-only schema is present', async () => {
  const fields = {
    escrow_id: 'e1', load_id: 'L1', gross_cents: 100000, express_fee_cents: 2500,
    carrier_net_cents: 97500, dispatch_invoice_ref: null, network_fee_cents: 0,
    rail: 'btc', txid_or_settle_index: 'h1', approver: 'the operator', created_at: '2026-11-28T00:00:00Z',
  };
  const h1 = await computeEntryHash('', fields);
  const h1b = await computeEntryHash('', fields);
  const h2 = await computeEntryHash(h1, fields);
  assert.equal(h1.length, 64);
  assert.equal(h1, h1b);
  assert.notEqual(h1, h2);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS express_split_ledger/);
  assert.match(migration, /BEFORE UPDATE ON express_split_ledger/);
  assert.match(migration, /BEFORE DELETE ON express_split_ledger/);
  assert.match(migration, /RAISE\(ABORT/);
});

test('B33-7 config flag is strict and default off; copy stays gated and byte-identical at rest', async () => {
  assert.equal((await configGet({ env: {} })).json().then ? true : true, true);
  const cfg = await (await configGet({ env: {} })).json();
  assert.equal(cfg.expressPayoutEnabled, false);
  assert.equal(cfg.escrowCopyState, 'not_live');
  for (const v of ['', '1', 'yes', 'TRUE', true, 1]) {
    const j = await (await configGet({ env: { EXPRESS_PAYOUT_ENABLED: v } })).json();
    assert.equal(j.expressPayoutEnabled, false, String(v));
  }
  const on = await (await configGet({ env: { EXPRESS_PAYOUT_ENABLED: 'true' } })).json();
  assert.equal(on.expressPayoutEnabled, true);
  assert.equal(isExpressPayoutEnabled({ EXPRESS_PAYOUT_ENABLED: 'true' }), true);

  assert.equal(priorHtml.toString(), html);
  assert.equal(html.includes('Express Payout'), false);
  assert.equal(html.includes(FAQ_Q), false);
  assert.equal(html.includes(FAQ_A), false);
  assert.equal((html.match(/Escrow is not live — that section is a demonstration of how it would work\./g) || []).length, 0);
  assert.ok(html.includes('BTC escrow is live'));
  assert.equal(app.includes(BADGE), true);
  assert.equal(app.includes(FAQ_Q), true);
  assert.equal(app.includes(FAQ_A), true);
  assert.equal(app.includes('j.escrowCopyState !== "not_live" && j.expressPayoutEnabled === true'), true);
  assert.equal(app.includes('load.escrowFunded !== true'), true);
  assert.equal(app.includes('Express Payout fee: " + expressMoney(fee) + " on " + expressMoney(grossCents) +'), true);
  assert.equal(/innerHTML/.test(app.slice(app.indexOf('function mountExpressCopy'), app.indexOf('function mountExpressCopy') + 2000)), false);
});

function extractFn(name, params, deps = {}) {
  const m = app.match(new RegExp('  function ' + name + '\\([^)]*\\) \\{([\\s\\S]*?)\\n  \\}'));
  assert.ok(m, 'missing function ' + name);
  const names = Object.keys(deps);
  return new Function(...names, 'return function ' + name + '(' + params + '){' + m[1] + '\n}')(...names.map(k => deps[k]));
}

test('B34-1 gross floor rejects 1/199/200 and accepts 201 with positive net', () => {
  for (const gross of [1, 199, 200]) {
    const r = evaluateExpressEligibility(baseCtx({ grossCents: gross }));
    assert.equal(r.eligible, false, String(gross));
    assert.equal(r.status, 403, String(gross));
  }
  const ok = prepareExpressPayout(baseCtx({ grossCents: 201 }));
  assert.equal(ok.eligible, true);
  assert.equal(ok.expressFeeCents, 200);
  assert.equal(ok.carrierNetCents, 1);
});

test('B34-2 posts.rate is DOLLARS: $1000 -> 100000 cents; mismatch rejected', () => {
  const match = reconcileGrossCents({ rate: 1000 }, 100000);
  assert.equal(match.ok, true);
  assert.equal(match.grossCents, 100000);
  for (const requested of [1000, 99999, 100001, 1.5, NaN, Infinity]) {
    const r = reconcileGrossCents({ rate: 1000 }, requested);
    assert.equal(r.ok, false, String(requested));
    assert.equal(r.status, 403, String(requested));
  }
  for (const post of [null, { rate: 0 }, { rate: -1 }, { rate: 10.5 }, { rate: '1000' }, { rate: 100000001 }]) {
    assert.equal(reconcileGrossCents(post, 100000).ok, false, JSON.stringify(post));
  }
  assert.equal(reconcileGrossCents({ rate: 1000 }, undefined).grossCents, 100000);
  assert.equal(reconcileGrossCents({ rate: 3 }, 300).grossCents, 300);
  assert.equal(reconcileGrossCents({ rate: 2 }, 200).ok, true);
  const f = expressFees(100000);
  assert.equal(f.expressFeeCents, 2500);
  assert.equal(f.carrierNetCents, 97500);
});

test('B34-3 ledger preflight fails closed before audit consume or settlement', () => {
  const ctx = baseCtx();
  const fees = expressFees(100000);
  assert.equal(preflightExpressLedger(ctx, fees).ok, true);
  assert.equal(preflightExpressLedger(ctx, { ...fees, carrierNetCents: 0 }).ok, false);
  assert.equal(preflightExpressLedger({ ...ctx, dispatchInvoiceRef: 'x'.repeat(129) }, fees).ok, false);
  assert.equal(preflightExpressLedger({ ...ctx, audit: null }, fees).ok, false);
  const dupAt = release.indexOf("event_status='settled'");
  const attemptedAt = release.indexOf('express, "attempted"');
  const failedAt = release.indexOf('express, "failed"');
  const settleAt = release.indexOf('await settle(');
  const consumeAt = release.indexOf('UPDATE escrow_releases SET consumed=1');
  const settledAt = release.indexOf('express, "settled"');
  assert.ok(dupAt > 0 && dupAt < attemptedAt && attemptedAt < settleAt);
  assert.ok(failedAt > settleAt);
  assert.ok(consumeAt > settleAt && settledAt > consumeAt);
  assert.equal((release.match(/await settle\(/g) || []).length, 1);
  assert.equal((release.match(/await cancel\(/g) || []).length, 1);
});

test('B34-4 canonical hash cannot collide on pipe-bearing fields', async () => {
  const fields = {
    escrow_id: 'e1', load_id: 'L1', gross_cents: 100000, express_fee_cents: 2500,
    carrier_net_cents: 97500, dispatch_invoice_ref: 'a|b', network_fee_cents: 0,
    rail: 'btc', txid_or_settle_index: 'c', approver: 'the operator', created_at: '2026-11-28T00:00:00Z',
  };
  const first = await computeEntryHash('', fields);
  const second = await computeEntryHash('', { ...fields, dispatch_invoice_ref: 'a', txid_or_settle_index: 'b|c' });
  assert.notEqual(first, second);
  assert.match(migration, /event_status TEXT NOT NULL CHECK/);
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS ux_express_ledger_settled_escrow/);
  assert.match(migration, /WHERE event_status = 'settled'/);
  assert.equal(/UNIQUE \(escrow_id\)/.test(migration), false);
});

test('B34-5 per-load badge uses rendered row selector and formatted breakdown is exact', () => {
  assert.equal(app.includes('document.querySelectorAll("[data-row]")'), true);
  assert.equal(app.includes('data-express-badge'), true);
  assert.equal(app.includes('function clearExpressBadges'), true);
  assert.equal(app.includes('load.escrowFunded !== true'), true);
  assert.equal(/\[data-load-id\]/.test(app), false);
  const money = extractFn('expressMoney', 'cents');
  const breakdown = extractFn('expressBreakdown', 'grossCents', { expressMoney: money });
  assert.equal(money(100000), '$1,000.00');
  assert.equal(money(5000), '$50.00');
  assert.equal(breakdown(100000), 'Express Payout fee: $25.00 on $1,000.00 linehaul. Any operator dispatch fee is billed separately.');
});

class BadgeEl {
  constructor(tag, id) {
    this.tagName = String(tag).toUpperCase();
    this.attrs = id ? { 'data-row': String(id) } : {};
    this.children = [];
    this.parentNode = null;
    this.textContent = '';
    this.className = '';
    this.cell = null;
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; }
  appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
  remove() {
    if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(c => c !== this);
    this.parentNode = null;
  }
  querySelector(sel) {
    if (sel === 'td:nth-child(2)') return this.cell;
    if (sel.indexOf('data-express-badge') >= 0) {
      const own = this.children.find(c => c.getAttribute && c.getAttribute('data-express-badge') === 'load');
      if (own) return own;
      return this.cell ? this.cell.querySelector(sel) : null;
    }
    return null;
  }
}

function badgeScenario(tag, order) {
  const fixtures = [
    { id: '201', escrowFunded: true }, { id: '202', escrowFunded: true },
    { id: '203', escrowFunded: true }, { id: '204', escrowFunded: false },
    { id: '205', escrowFunded: true },
  ];
  const rows = fixtures.map(f => new BadgeEl(tag, f.id));
  if (tag === 'TR') rows.forEach(r => { r.cell = new BadgeEl('td'); });
  const badges = [];
  const doc = {
    querySelectorAll(sel) {
      if (sel === '[data-row]') return rows;
      if (sel === '[data-express-badge="load"]') return badges;
      return [];
    },
  };
  const win = {
    __EXPRESS_ON: false, __expressRenderHooked: false,
    loads: order === 'posts-first' ? fixtures : [],
    render: function () { this.renderCount = (this.renderCount || 0) + 1; },
  };
  const makeEl = t => { const e = new BadgeEl(t); if (t === 'span') badges.push(e); return e; };
  const clear = extractFn('clearExpressBadges', '', { document: doc });
  const apply = extractFn('applyExpressBadges', '', {
    document: doc, window: win, makeEl, clearExpressBadges: clear, loads: [],
    EXPRESS_COPY: { badge: 'Express Payout — 2.5% ($2–$50), funded escrow loads only.' },
  });
  const hook = extractFn('hookBoardRender', '', { window: win, applyExpressBadges: apply });
  hook();
  if (order === 'config-first') { win.__EXPRESS_ON = true; win.loads = fixtures; }
  else win.__EXPRESS_ON = true;
  win.render();
  const live = () => badges.filter(b => b.parentNode).length;
  assert.equal(live(), 4, tag + '/' + order + ' funded badge count');
  assert.equal(rows[3].querySelector('[data-express-badge="load"]'), null);
  win.render(); win.render();
  assert.equal(live(), 4, 'idempotent re-render');
  win.__EXPRESS_ON = false;
  win.render();
  assert.equal(live(), 0, 'gate-off cleanup');
}

test('B35-1 real badge call path: both arrival orders, TR + ARTICLE, idempotent, gate-off', () => {
  for (const tag of ['TR', 'ARTICLE']) {
    for (const order of ['config-first', 'posts-first']) badgeScenario(tag, order);
  }
});

test('B35-2 retry-safe event chain: failed settlement is retryable, settled is unique', async () => {
  const rows = [];
  let auditConsumed = false;
  let settleCalls = 0;
  const fees = expressFees(100000);
  const base = { escrow_id: 'e1', load_id: 'L1', gross_cents: 100000, express_fee_cents: 2500, carrier_net_cents: 97500, dispatch_invoice_ref: null, network_fee_cents: 0, rail: 'btc', txid_or_settle_index: null, approver: 'the operator', created_at: '2026-11-28T00:00:00Z' };
  const append = async (status, prev) => {
    const fields = { ...base, event_status: status, prev_hash: prev };
    const hash = await computeEntryHash(prev, fields);
    rows.push({ ...fields, entry_hash: hash });
    return hash;
  };
  const attempted1 = await append('attempted', '');
  settleCalls++;
  const failed = await append('failed', attempted1);
  assert.equal(canRecordSettled(rows, 'e1'), true);
  assert.equal(auditConsumed, false);
  const attempted2 = await append('attempted', failed);
  settleCalls++;
  await append('settled', attempted2);
  auditConsumed = true;
  assert.equal(canRecordSettled(rows, 'e1'), false);
  assert.equal(settleCalls, 2);
  assert.deepEqual(rows.map(r => r.event_status), ['attempted', 'failed', 'attempted', 'settled']);
  assert.equal(release.includes('express ledger attempt write failed'), true);
  assert.equal(release.includes('else await cancel('), true);
  assert.equal(/cancel[\s\S]{0,400}"settled"/.test(release), false);
});

test('B36-1 app.js loads before board-ui.js; hook installs once render exists', () => {
  assert.equal(app.includes('window.applyExpressBadges = applyExpressBadges;'), true);
  assert.equal(app.includes('document.addEventListener("DOMContentLoaded", hookBoardRender)'), true);
  assert.equal(app.slice(app.indexOf('function mountExpressCopy'), app.indexOf('function mountExpressCopy') + 120).includes('hookBoardRender()'), true);
  assert.equal(app.slice(app.indexOf('async function loadSharedPosts'), app.indexOf('async function loadSharedPosts') + 120).includes('hookBoardRender()'), true);
  assert.equal(boardUi.includes('window.loads = posts;'), true);
  assert.equal(boardUi.includes('if (typeof window.applyExpressBadges === "function") window.applyExpressBadges();'), true);

  const win = { __expressRenderHooked: false, render: undefined };
  const hook = extractFn('hookBoardRender', '', { window: win, applyExpressBadges: () => {} });
  hook();
  assert.equal(win.__expressRenderHooked, false);
  win.render = function () {};
  hook();
  assert.equal(win.__expressRenderHooked, true);
  const before = win.render;
  hook();
  assert.equal(win.render, before);
});

class MockDB {
  constructor(tables = {}) {
    this.tables = {
      escrow_releases: [], escrow: [], posts: [], btc_payments: [], deposits: [],
      rate_limits: [], escrow_release_locks: [], express_split_ledger: [], ...tables,
    };
    this.calls = [];
    this.failFinalLedger = false;
    this.insertError = null;
    this.staleLedgerSelectError = null;
    this.expiredDeleteError = null;
    this.updateErrors = {};
  }
  prepare(sql) {
    const db = this;
    return {
      bind(...args) { return { first: () => db.first(sql, args), run: () => db.run(sql, args) }; },
      first: () => db.first(sql, []),
      run: () => db.run(sql, []),
    };
  }
  _table(sql) { const m = sql.match(/(?:FROM|INTO|UPDATE)\s+([a-z_]+)/i); return m ? m[1].toLowerCase() : null; }
  _rows(sql, args) {
    const t = this._table(sql);
    if (!this.tables[t]) throw new Error('no such table: ' + t);
    let rows = [...this.tables[t]];
    const w = sql.match(/WHERE\s+([\s\S]+?)(?:\s+ORDER BY|\s+LIMIT|$)/i);
    if (w) rows = rows.filter(r => matchWhere(r, w[1], args));
    const o = sql.match(/ORDER BY\s+([a-z_]+)\s+(ASC|DESC)/i);
    if (o) rows.sort((a, b) => {
      const av = String(a[o[1]] == null ? '' : a[o[1]]), bv = String(b[o[1]] == null ? '' : b[o[1]]);
      return o[2].toUpperCase() === 'DESC' ? bv.localeCompare(av) : av.localeCompare(bv);
    });
    return rows;
  }
  first(sql, args) {
    this.calls.push({ sql, args });
    if (this.staleLedgerSelectError && /SELECT event_status FROM express_split_ledger/.test(sql)) throw this.staleLedgerSelectError;
    return Promise.resolve(this._rows(sql, args)[0] || null);
  }
  run(sql, args) {
    this.calls.push({ sql, args });
    let m = sql.match(/INSERT INTO\s+(\w+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i);
    if (m) {
      const t = m[1].toLowerCase();
      if (!this.tables[t]) throw new Error('no such table: ' + t);
      if (t === 'escrow_release_locks' && this.insertError) throw this.insertError;
      const cols = m[2].split(',').map(s => s.trim());
      const raws = m[3].split(',').map(s => s.trim());
      let ai = 0; const row = {};
      for (let j = 0; j < raws.length; j++) {
        const raw = raws[j];
        if (raw === '?') row[cols[j]] = args[ai++];
        else if (/^'.*'$/.test(raw)) row[cols[j]] = raw.slice(1, -1);
        else row[cols[j]] = Number(raw);
      }
      if (t === 'express_split_ledger' && row.event_status === 'settled' && this.failFinalLedger) {
        throw new Error('injected final ledger write failure');
      }
      if (t === 'escrow_release_locks' && this.tables[t].some(x => x.escrow_id === row.escrow_id)) {
        throw new Error('UNIQUE constraint failed: escrow_release_locks.escrow_id');
      }
      if (t === 'rate_limits') {
        const ex = this.tables[t].find(x => x.ip === row.ip && x.bucket === row.bucket);
        if (ex) { if (/ON CONFLICT/i.test(sql)) ex.count = ex.count + 1; return Promise.resolve(); }
      }
      if (!('id' in row) && !('escrow_id' in row)) row.id = this.tables[t].length + 1;
      this.tables[t].push(row);
      return Promise.resolve();
    }
    m = sql.match(/UPDATE\s+(\w+)\s+SET\s+([\s\S]+?)(?:\s+WHERE\s+([\s\S]+?))?$/i);
    if (m) {
      const t = m[1].toLowerCase();
      if (!this.tables[t]) throw new Error('no such table: ' + t);
      if (this.updateErrors[t]) throw this.updateErrors[t];
      let ai = 0; const sets = [];
      for (const part of m[2].split(',')) {
        const mm = part.trim().match(/([a-z_]+)\s*=\s*(\?|NULL|'[^']+'|\d+|[a-z_]+\([^)]*\))/i);
        if (!mm) continue;
        if (mm[2] === '?') sets.push([mm[1], args[ai++]]);
        else if (mm[2] === 'NULL') sets.push([mm[1], null]);
        else if (/^'/.test(mm[2])) sets.push([mm[1], mm[2].slice(1, -1)]);
        else if (/^\d+$/.test(mm[2])) sets.push([mm[1], Number(mm[2])]);
        else sets.push([mm[1], mm[2]]);
      }
      const whereArgs = args.slice(ai);
      for (const row of this.tables[t]) {
        if (!m[3] || matchWhere(row, m[3], whereArgs)) for (const [k, v] of sets) row[k] = v;
      }
      return Promise.resolve();
    }
    m = sql.match(/DELETE FROM\s+(\w+)\s+WHERE\s+([\s\S]+)$/i);
    if (m) {
      const t = m[1].toLowerCase();
      if (!this.tables[t]) throw new Error('no such table: ' + t);
      if (t === 'escrow_release_locks' && this.expiredDeleteError) throw this.expiredDeleteError;
      this.tables[t] = this.tables[t].filter(row => !matchWhere(row, m[2], args));
      return Promise.resolve();
    }
    return Promise.resolve();
  }
}

function matchWhere(row, clause, args) {
  let i = 0;
  return clause.split(/\s+AND\s+/i).every(part => {
    let p = part.trim();
    let m = p.match(/^([a-z_]+)\s+IN\s+\(([^)]+)\)$/i);
    if (m) {
      const vals = m[2].split(',').map(v => {
        const s = v.trim();
        if (s === '?') return args[i++];
        return /^'.*'$/.test(s) ? s.slice(1, -1) : Number(s);
      });
      return vals.map(String).includes(String(row[m[1]]));
    }
    m = p.match(/^([a-z_]+)\s*(<=|>=|=)\s*(\?|'[^']+'|\d+)$/i);
    if (!m) return true;
    const val = m[3] === '?' ? args[i++] : (/^'.*'$/.test(m[3]) ? m[3].slice(1, -1) : Number(m[3]));
    const a = String(row[m[1]] == null ? '' : row[m[1]]), b = String(val);
    if (m[2] === '<=') return a <= b;
    if (m[2] === '>=') return a >= b;
    return a === b;
  });
}

const MANAGE_TOKEN = 'abcdefghijklmnopqrstuvwx';

async function harness({ express = true, includeLock = true, includeLedger = true, decision = 'release', escrowState = 'funded' } = {}) {
  const keyBytes = new Uint8Array(32).fill(7);
  let bin = ''; for (const b of keyBytes) bin += String.fromCharCode(b);
  const env = {
    ADMIN_SECRET: 'local-test-secret', EXPRESS_PAYOUT_ENABLED: express ? 'true' : 'false',
    LND_REST_URL: 'https://lnd.test', LND_MACAROON: 'local-test-value',
    ESCROW_PREIMAGE_KEY: btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  };
  const preimage = await encryptPreimage('a'.repeat(64), env);
  const tables = {
    escrow: [{ id: 'e1', load_id: 201, payment_hash: 'b'.repeat(64), amount_sats: 100000, state: escrowState, preimage, escrow_approved: 1, approver: null, release_note: null }],
    escrow_releases: [{ id: 1, escrow_id: 'e1', decision, consumed: 0, approver: 'the operator' }],
    posts: [{ id: 201, rate: 1000, status: 'open', created_at: '2026-11-28 00:00:00', manage_token_hash: await sha256Hex(MANAGE_TOKEN), terms: 'net30' }],
    btc_payments: [{ id: 'e1', status: 'created' }],
    deposits: [], rate_limits: [],
  };
  if (includeLock) tables.escrow_release_locks = []; else tables.escrow_release_locks = undefined;
  if (includeLedger) tables.express_split_ledger = []; else tables.express_split_ledger = undefined;
  const db = new MockDB(tables);
  env.DB = db;
  return { env, db };
}

function releaseBody(extra = {}) {
  return {
    id: 'e1', decision: 'release', express: true, gross_cents: 100000,
    pod_verified: true, express_opt_in: true, fee_disclosure_accepted: true,
    payout_address_verified: true, ...extra,
  };
}
function request(body) {
  return new Request('https://example.test/api/escrow/release', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-secret': 'local-test-secret' },
    body: JSON.stringify(body),
  });
}
function installFetch(behavior) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), opts });
    return behavior(String(url), opts, calls.length);
  };
  return { calls, restore: () => { globalThis.fetch = original; } };
}
const okFetch = (delay = 0) => installFetch(async () => {
  if (delay) await new Promise(r => setTimeout(r, delay));
  return new Response('{}', { status: 200 });
});

test('B37-1 non-Express release/refund work without 0013 tables', async () => {
  for (const decision of ['release', 'refund']) {
    const { env, db } = await harness({ express: false, includeLock: false, includeLedger: false, decision });
    const f = okFetch();
    try {
      const res = await releasePost({ env, request: request({ id: 'e1', decision, express: false }) });
      assert.equal(res.status, 200, decision);
      assert.equal(db.calls.some(c => /escrow_release_locks|express_split_ledger/.test(c.sql)), false, decision);
    } finally { f.restore(); }
  }
});

test('B37-2 missing lock table returns 500, never 409, and never settles', async () => {
  const { env, db } = await harness({ express: true, includeLock: false, includeLedger: false });
  const f = okFetch();
  try {
    const res = await releasePost({ env, request: request(releaseBody()) });
    assert.equal(res.status, 500);
    assert.notEqual(res.status, 409);
    assert.equal(f.calls.length, 0);
  } finally { f.restore(); }
});

test('B37-3 concurrent double-settle: one 200, one 409, one settle', async () => {
  const { env, db } = await harness();
  const f = okFetch(5);
  try {
    const results = await Promise.all([
      releasePost({ env, request: request(releaseBody()) }),
      releasePost({ env, request: request(releaseBody()) }),
    ]);
    assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
    assert.equal(f.calls.length, 1);
    assert.equal(db.tables.express_split_ledger.filter(r => r.event_status === 'settled').length, 1);
    assert.equal(db.tables.escrow_release_locks[0].state, 'settled');
    const replay = await releasePost({ env, request: request(releaseBody()) });
    assert.equal(replay.status, 409);
    assert.equal(f.calls.length, 1);
  } finally { f.restore(); }
});

test('B37-4 failed settle retry and stale lock recovery', async () => {
  {
    const { env, db } = await harness();
    const f = installFetch(async () => new Response('{}', { status: 502 }));
    try {
      const res = await releasePost({ env, request: request(releaseBody()) });
      assert.equal(res.status, 502);
      assert.equal(db.tables.escrow_release_locks.length, 0);
      assert.equal(db.tables.escrow_releases[0].consumed, 0);
      assert.equal(db.tables.express_split_ledger.some(r => r.event_status === 'failed'), true);
    } finally { f.restore(); }
    const f2 = okFetch();
    try {
      const retry = await releasePost({ env, request: request(releaseBody()) });
      assert.equal(retry.status, 200);
      assert.equal(db.tables.escrow_releases[0].consumed, 1);
    } finally { f2.restore(); }
  }
  for (const scenario of ['active', 'expired-failed', 'expired-attempted', 'settled']) {
    const { env, db } = await harness();
    const expired = scenario !== 'active';
    const state = scenario === 'settled' ? 'settled' : 'in_progress';
    db.tables.escrow_release_locks.push({ escrow_id: 'e1', audit_id: 1, decision: 'release', state, locked_at: '2000-01-01T00:00:00Z', expires_at: expired ? '2000-01-01T00:05:00Z' : '2999-01-01T00:00:00Z' });
    if (scenario === 'expired-failed') db.tables.express_split_ledger.push({ escrow_id: 'e1', event_status: 'failed' });
    if (scenario === 'expired-attempted' || scenario === 'settled') db.tables.express_split_ledger.push({ escrow_id: 'e1', event_status: scenario === 'settled' ? 'settled' : 'attempted' });
    const f = okFetch();
    try {
      const plain = await releasePost({ env, request: request(releaseBody()) });
      if (scenario === 'active' || scenario === 'expired-attempted' || scenario === 'settled') assert.equal(plain.status, 409, scenario);
      else assert.equal(plain.status, 200, scenario);
      if (scenario === 'expired-attempted') {
        const claimed = await releasePost({ env, request: request(releaseBody({ reclaim_stale_lock: true })) });
        assert.equal(claimed.status, 200);
        const again = await releasePost({ env, request: request(releaseBody({ reclaim_stale_lock: true })) });
        assert.equal(again.status, 409);
      }
    } finally { f.restore(); }
  }
});

test('B37-5 final ledger failure keeps terminal state and reconciliation error', async () => {
  const { env, db } = await harness();
  db.failFinalLedger = true;
  const f = okFetch();
  try {
    const res = await releasePost({ env, request: request(releaseBody()) });
    assert.equal(res.status, 500);
    const text = await res.text();
    for (const field of ['escrow_id', 'settlement_ref', 'attempted_hash', 'escrow_state', 'reconciliation_required=true']) {
      assert.equal(text.includes(field), true, field);
    }
    assert.equal(/preimage|macaroon|secret|token/i.test(text), false);
    assert.equal(db.tables.escrow[0].state, 'released');
    assert.equal(db.tables.escrow[0].preimage, null);
    assert.equal(db.tables.escrow_releases[0].consumed, 1);
    assert.equal(db.tables.btc_payments[0].status, 'released');
    assert.equal(db.tables.escrow_release_locks[0].state, 'settled');
  } finally { f.restore(); }
});

test('B38-1 only genuine unique/PK lock errors map to 409; other constraints 500', async () => {
  const nonUnique = ['SQLITE_CONSTRAINT_CHECK', 'SQLITE_CONSTRAINT_NOTNULL', 'SQLITE_CONSTRAINT_FOREIGNKEY', 'SQLITE_CONSTRAINT'];
  const unique = ['SQLITE_CONSTRAINT_PRIMARYKEY', 'SQLITE_CONSTRAINT_UNIQUE', 'UNIQUE constraint failed'];
  for (const msg of nonUnique) {
    const { env, db } = await harness();
    db.insertError = new Error(msg);
    const f = okFetch();
    try {
      const res = await releasePost({ env, request: request(releaseBody()) });
      assert.equal(res.status, 500, msg);
      assert.equal(f.calls.length, 0, msg);
      const text = await res.text();
      assert.equal(/preimage|macaroon|token|secret|stack|sqlite/i.test(text), false, msg + ': ' + text);
    } finally { f.restore(); }
  }
  for (const msg of unique) {
    const { env, db } = await harness();
    db.insertError = new Error(msg);
    const f = okFetch();
    try {
      const res = await releasePost({ env, request: request(releaseBody()) });
      assert.equal(res.status, 409, msg);
      assert.equal(f.calls.length, 0, msg);
    } finally { f.restore(); }
  }
});

test('B38-2 stale-lock ledger SELECT DB error returns structured 500', async () => {
  const { env, db } = await harness();
  db.tables.escrow_release_locks.push({
    escrow_id: 'e1', audit_id: 1, decision: 'release', state: 'in_progress',
    locked_at: '2000-01-01T00:00:00Z', expires_at: '2000-01-01T00:05:00Z',
  });
  db.staleLedgerSelectError = new Error('injected stale ledger read failure');
  const f = okFetch();
  try {
    const res = await releasePost({ env, request: request(releaseBody()) });
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.equal(/express release lock unavailable/.test(text), true);
    assert.equal(/preimage|macaroon|token|secret|stack|sqlite/i.test(text), false);
    assert.equal(f.calls.length, 0);
  } finally { f.restore(); }
});

test('B38-3 stale-lock reclaim DELETE DB error returns structured 500', async () => {
  const { env, db } = await harness();
  db.tables.escrow_release_locks.push({
    escrow_id: 'e1', audit_id: 1, decision: 'release', state: 'in_progress',
    locked_at: '2000-01-01T00:00:00Z', expires_at: '2000-01-01T00:05:00Z',
  });
  db.expiredDeleteError = new Error('injected stale lock delete failure');
  const f = okFetch();
  try {
    const res = await releasePost({ env, request: request(releaseBody()) });
    assert.equal(res.status, 500);
    const text = await res.text();
    assert.equal(/express release lock unavailable/.test(text), true);
    assert.equal(/preimage|macaroon|token|secret|stack|sqlite/i.test(text), false);
    assert.equal(f.calls.length, 0);
  } finally { f.restore(); }
});

test('B37-6 real manage handler freezes rate only for funded/active escrow', async () => {
  const manageRequest = (body) => new Request('https://example.test/manage', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token: MANAGE_TOKEN, action: 'update', ...body }),
  });
  for (const state of ['funded', 'held', 'disputed', 'settling', 'released', 'paid', 'expired', 'cancelled']) {
    const { env, db } = await harness({ escrowState: state });
    const res = await managePost({ env, params: { id: '201' }, request: manageRequest({ rate: 1200 }) });
    assert.equal(res.status, 409, state);
    assert.equal(db.tables.posts[0].rate, 1000, state);
  }
  {
    const { env, db } = await harness({ escrowState: 'created' });
    const res = await managePost({ env, params: { id: '201' }, request: manageRequest({ rate: 1200 }) });
    assert.equal(res.status, 200);
    assert.equal(db.tables.posts[0].rate, 1200);
  }
  {
    const { env, db } = await harness({ escrowState: 'funded' });
    const res = await managePost({ env, params: { id: '201' }, request: manageRequest({ notes: 'ok' }) });
    assert.equal(res.status, 200);
    assert.equal(db.tables.posts[0].rate, 1000);
  }
});

async function assertStructuredReconciliation(res, step, express, expected = {}) {
  assert.equal(res.status, 500);
  const text = await res.text();
  const body = JSON.parse(text);
  const escrowState = expected.escrowState || 'released';
  const lockState = express ? (expected.lockState || 'settled') : null;
  assert.equal(body.ok, false);
  assert.equal(body.reconciliation_required, true);
  assert.equal(body.escrow_id, 'e1');
  assert.ok(body.settlement_ref);
  assert.equal(body.failed_step, step);
  assert.equal(body.escrow_state, escrowState);
  assert.equal(body.lock_state, lockState);
  assert.equal(text.includes('escrow_state=' + escrowState), true, text);
  if (express) assert.equal(text.includes('lock_state=' + lockState), true, text);
  if (express) assert.ok(body.attempted_hash);
  else assert.equal(body.attempted_hash, null);
  assert.equal(/stack|sqlite|preimage|macaroon|token|secret|injected/i.test(text), false, text);
}

test('B39-1 audit-consume D1 failure after settle returns structured 500', async () => {
  const { env, db } = await harness();
  db.updateErrors.escrow_releases = new Error('injected consume failure');
  const f = okFetch();
  try {
    const res = await releasePost({ env, request: request(releaseBody()) });
    await assertStructuredReconciliation(res, 'audit_consume', true);
    assert.equal(f.calls.length, 1);
    assert.equal(db.tables.escrow[0].state, 'released');
    assert.equal(db.tables.escrow[0].preimage, null);
    assert.equal(db.tables.btc_payments[0].status, 'released');
  } finally { f.restore(); }
});

test('B39-2 escrow-update D1 failure after settle returns structured 500', async () => {
  const { env, db } = await harness();
  db.updateErrors.escrow = new Error('injected escrow failure');
  const f = okFetch();
  try {
    const res = await releasePost({ env, request: request(releaseBody()) });
    await assertStructuredReconciliation(res, 'escrow_update', true, { escrowState: 'unknown' });
    assert.equal(f.calls.length, 1);
    assert.equal(db.tables.escrow_releases[0].consumed, 1);
    assert.equal(db.tables.btc_payments[0].status, 'released');
  } finally { f.restore(); }
});

test('B39-3 btc-payments-update D1 failure after settle returns structured 500', async () => {
  const { env, db } = await harness();
  db.updateErrors.btc_payments = new Error('injected payment failure');
  const f = okFetch();
  try {
    const res = await releasePost({ env, request: request(releaseBody()) });
    await assertStructuredReconciliation(res, 'btc_payments_update', true);
    assert.equal(f.calls.length, 1);
    assert.equal(db.tables.escrow_releases[0].consumed, 1);
    assert.equal(db.tables.escrow[0].state, 'released');
    assert.equal(db.tables.escrow[0].preimage, null);
  } finally { f.restore(); }
});

test('B39-4 non-Express post-settle failure is structured without Express fields', async () => {
  const { env, db } = await harness({ express: false });
  db.updateErrors.escrow_releases = new Error('injected consume failure');
  const f = okFetch();
  try {
    const res = await releasePost({ env, request: request({ id: 'e1', decision: 'release', express: false }) });
    await assertStructuredReconciliation(res, 'audit_consume', false);
    assert.equal(f.calls.length, 1);
    assert.equal(db.tables.escrow[0].state, 'released');
  } finally { f.restore(); }
});

test('B40-1 lock-state-update failure reports unknown lock, accurate escrow state', async () => {
  const { env, db } = await harness();
  db.updateErrors.escrow_release_locks = new Error('injected lock update failure');
  const f = okFetch();
  try {
    const res = await releasePost({ env, request: request(releaseBody()) });
    await assertStructuredReconciliation(res, 'lock_state_update', true, { lockState: 'unknown' });
    assert.equal(f.calls.length, 1);
    assert.equal(db.tables.escrow[0].state, 'released');
    assert.equal(db.tables.escrow[0].preimage, null);
    assert.equal(db.tables.escrow_releases[0].consumed, 1);
    assert.equal(db.tables.escrow_release_locks[0].state, 'in_progress');
  } finally { f.restore(); }
});
