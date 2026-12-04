import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { onRequestGet } from '../functions/api/config.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'public/index.html'), 'utf8');
const app = readFileSync(join(root, 'public/assets/app.js'), 'utf8');
const board = readFileSync(join(root, 'public/assets/board-ui.js'), 'utf8');
const cfgSrc = readFileSync(join(root, 'functions/api/config.js'), 'utf8');
const css = readFileSync(join(root, 'public/assets/styles.css'), 'utf8');
const OPTION_B = 'Escrow is not live — that section is a demonstration of how it would work.';
const ARMED = { ESCROW_LIVE: 'true', LND_REST_URL: 'configured', LND_MACAROON: 'configured', BTC_PROVIDER: 'onchain' };

async function configFor(env) {
  const res = await onRequestGet({ env });
  return await res.json();
}

test('B29-1 default unset is fail-closed even when escrow API is armed', async () => {
  const cfg = await configFor({ ...ARMED });
  assert.equal(cfg.escrowLive, true);
  assert.equal(cfg.escrowMock, false);
  assert.equal(cfg.escrowCopyState, 'not_live');
});

test('B29-2 invalid state values are fail-closed', async () => {
  for (const value of ['true', 'live', '1', 'usdc_live', '', 'BTC_LIVE', 'btc-live']) {
    const cfg = await configFor({ ...ARMED, ESCROW_COPY_STATE: value });
    assert.equal(cfg.escrowCopyState, 'not_live', value);
  }
});

test('B29-3 btc_live alone cannot override escrowLive=false or escrowMock=true', async () => {
  const liveOff = await configFor({ ...ARMED, ESCROW_LIVE: 'false', ESCROW_COPY_STATE: 'btc_live' });
  assert.equal(liveOff.escrowCopyState, 'not_live');
  const mocked = await configFor({ ...ARMED, LND_MOCK: 'true', ESCROW_COPY_STATE: 'btc_live' });
  assert.equal(mocked.escrowCopyState, 'not_live');
  assert.equal(mocked.escrowMock, true);
});

test('B29-4 exact approved triple yields btc_live and preserves legacy fields', async () => {
  const cfg = await configFor({ ...ARMED, ESCROW_COPY_STATE: 'btc_live' });
  assert.equal(cfg.escrowCopyState, 'btc_live');
  assert.equal(cfg.escrowLive, true);
  assert.equal(cfg.escrowMock, false);
  assert.equal(cfg.btcProvider, 'onchain');
  assert.ok('usdcBase' in cfg);
  assert.ok('factoringUrl' in cfg);
  assert.ok('usdPayLinks' in cfg);
});

test('B29-5 client starts closed, has one server gate, ships live-aligned static copy, and fail-closes in place', () => {
  assert.equal(html.includes('window.__ESCROW_COPY_STATE="not_live"'), true);
  assert.equal(/__HOLDING_COPY_ACTIVE/.test(html + app + board), false);
  assert.equal(app.includes('j.escrowCopyState === "btc_live" && j.escrowLive === true && j.escrowMock !== true'), true);
  assert.equal(app.includes('window.__ESCROW_COPY_STATE = copyLive ? "btc_live" : "not_live"'), true);
  // earlier revision: the old early-return left static live copy up in fail-closed mode.
  assert.equal(app.includes('if (!liveCopy) return;'), false);
  assert.equal((html.match(/Escrow is not live — that section is a demonstration of how it would work\./g) || []).length, 0);
  assert.ok(html.includes('BTC escrow is live: funds are held by the LND node, not by the operator'));
  assert.equal(/not live|not offered/i.test(board), true);
  const markup = html.replace(/<script[\s\S]*?<\/script>/gi, '');
  assert.equal(/escrow is live|funds are held|BTC escrow is live/i.test(markup), true);
});

// earlier revision: both renderings live in one deterministic map; the fail-closed
// rendering can never contain a live-escrow phrase.
function escrowSurfaces() {
  const m = app.match(/var ESCROW_SURFACES = (\{[\s\S]*?\n  \});/);
  assert.ok(m, 'missing ESCROW_SURFACES map');
  return new Function('return (' + m[1] + ')')();
}

test('B156-1 every static escrow surface has a LIVE and a fail-closed rendering', () => {
  const map = escrowSurfaces();
  assert.deepEqual(Object.keys(map).sort(), ['faq-answer', 'footer', 'how-body', 'how-h2', 'how-lead', 'pay-option', 'post-hint']);
  const liveOnly = [/BTC escrow is live/i, /funds are held by the LND node/i, /live \(hold invoice\)/i];
  for (const key of Object.keys(map)) {
    const entry = map[key];
    assert.ok(entry.live && entry.notLive, key + ' needs both renderings');
    assert.notEqual(entry.live, entry.notLive, key + ' renderings must differ');
    for (const re of liveOnly) assert.equal(re.test(entry.notLive), false, key + ': ' + re);
    assert.equal((html.match(new RegExp('data-escrow-surface="' + key + '"', 'g')) || []).length, 1, key + ' declared exactly once in index.html');
  }
});

test('B156-2 fail-closed branch rewrites surfaces, empties the mount, and covers a config fetch error', () => {
  assert.ok(app.includes('rewriteEscrowTextNodes(LIVE_TO_SAFE)'));
  assert.ok(app.includes('if (mountOff) mountOff.innerHTML = "";'));
  assert.ok(app.includes('data-escrow-surface'));
  const catchAt = app.indexOf('config failure must not break the board');
  assert.ok(catchAt > -1, 'config catch marker missing');
  const catchBlock = app.slice(catchAt - 320, catchAt);
  assert.match(catchBlock, /__ESCROW_COPY_STATE = "not_live"/);
  assert.match(catchBlock, /applyEscrowWording\(\)/);
  assert.equal(/BTC escrow is live: funds are held by the LND node/.test(catchBlock), false);
});

function rules(name) {
  const m = app.match(new RegExp('var ' + name + ' = (\\[[\\s\\S]*?\\]);'));
  assert.ok(m, 'missing rule array ' + name);
  return JSON.parse(m[1]);
}

test('B30-6 simulated btc_live rules leave no closed-state wording in body copy', () => {
  let live = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
  const htmlRules = rules('HTML_RULES');
  const staticRules = rules('STATIC_RULES');
  for (const [from, to] of htmlRules) live = live.split(from).join(to);
  for (const [from, to] of staticRules) live = live.split(from).join(to);
  assert.equal(live.includes(OPTION_B), false);
  assert.equal(/not live|not offered yet/i.test(live), false);
  assert.equal(/DEMONSTRATION, COMING SOON/i.test(live), false);
});

test('B30-7 modified files carry no banned claim strings', () => {
  const ent = 'LL' + 'C';
  const brk = 'bro' + 'ker';
  const usd = 'USDC is ' + 'live';
  const bad = [
    new RegExp('\\b' + ent + '\\b', 'i'),
    new RegExp('the operator (?:is|as) a ' + brk, 'i'),
    new RegExp('we are a ' + brk, 'i'),
    new RegExp(usd, 'i'),
  ];
  for (const text of [cfgSrc, html, app, css]) {
    for (const re of bad) assert.equal(re.test(text), false, text.length + ': ' + re);
  }
});

test('B30-8 mobile overflow CSS guards are present without changing desktop rules', () => {
  assert.equal(/\.filterrow\{[^}]*min-width:0/.test(css), true);
  assert.equal(/\.pills\{[^}]*min-width:0;max-width:100%/.test(css), true);
  assert.equal(/\.mathbar\{[^}]*min-width:0/.test(css), true);
  assert.equal(/\.mathgrid\{[^}]*grid-template-columns:repeat\(4,140px\)/.test(css), true);
  const mob = css.slice(css.indexOf('@media(max-width:979px)'), css.indexOf('@media(max-width:390px)'));
  assert.equal(/\.mathgrid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/.test(mob), true);
  assert.equal(/\.mathgrid label,\.mathgrid input\{min-width:0;max-width:100%\}/.test(mob), true);
});
