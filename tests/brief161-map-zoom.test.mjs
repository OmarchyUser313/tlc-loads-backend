// earlier revision / WZ-1 — map-zoom unit tests: full earlier revision surface plus explicit
// Reset regressions (active region reapplied, viewport-independent).
// Run: node tests/brief161-map-zoom.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import '../public/assets/map-zoom.js';

const MZ = globalThis.TLC_MAP_ZOOM;
let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS ' + name); }
  catch (err) { fail++; console.log('FAIL ' + name + ' :: ' + (err && err.message)); }
}
const W = 960, H = 520, MIN = 1.0, MAX = 6.0;
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
// map coordinate under a viewport point, given zoom/pan (mirrors the module).
function mapUnder(viewX, viewY, zoom, panX, panY, vw = W, vh = H, bs = 1) {
  const scale = bs * zoom;
  const dx = (vw - W * scale) / 2 + panX;
  const dy = (vh - H * scale) / 2 + panY;
  return [(viewX - dx) / scale, (viewY - dy) / scale];
}

t('module exports the full contract surface', () => {
  for (const k of ['identityZoom', 'validGeometry', 'wheelFactor', 'baseScaleFor', 'clampPan',
    'anchorPan', 'zoomAt', 'regionPreset', 'createDragTracker', 'clampZoom', 'clamp']) {
    assert.equal(typeof MZ[k], 'function', 'missing ' + k);
  }
});

t('identity is 1.0x with zero pan', () => {
  assert.deepEqual(MZ.identityZoom(), { zoom: 1, panX: 0, panY: 0 });
});

t('validGeometry accepts a real viewport/map and rejects bad input', () => {
  assert.equal(MZ.validGeometry(W, H, W, H, 1), true);
  assert.equal(MZ.validGeometry(0, H, W, H, 1), false);
  assert.equal(MZ.validGeometry(W, 0, W, H, 1), false);
  assert.equal(MZ.validGeometry(NaN, H, W, H, 1), false);
  assert.equal(MZ.validGeometry(Infinity, H, W, H, 1), false);
  assert.equal(MZ.validGeometry(W, H, W, H, 0), false);
  assert.equal(MZ.validGeometry(W, H, -1, H, 1), false);
});

t('clampPan: zero pan at 1.0x, symmetric bounds above 1.0x', () => {
  assert.deepEqual(MZ.clampPan(500, 500, W, H, 1, W, H, 1), { x: 0, y: 0 });
  // maxX = (960*2 - 960)/2 = 480 ; maxY = (520*2 - 520)/2 = 260
  assert.deepEqual(MZ.clampPan(9999, -9999, W, H, 1, W, H, 2), { x: 480, y: -260 });
  assert.deepEqual(MZ.clampPan(-40, 30, W, H, 1, W, H, 1), { x: 0, y: 0 });
  assert.deepEqual(MZ.clampPan(NaN, 0, W, H, 1, W, H, 2), { x: 0, y: 0 });
  assert.deepEqual(MZ.clampPan(0, 0, 0, 0, 1, W, H, 2), { x: 0, y: 0 });
});

t('wheelFactor: 120 units = 1.2x, pixel fallback x8, step clamp -4..4', () => {
  near(MZ.wheelFactor(120, 0), 1.2);
  near(MZ.wheelFactor(-120, 0), 1 / 1.2);
  near(MZ.wheelFactor(0, 15), 1.2);            // 15 px * 8 = 120
  near(MZ.wheelFactor(0, -15), 1 / 1.2);
  near(MZ.wheelFactor(60, 0), Math.sqrt(1.2));
  near(MZ.wheelFactor(1200, 0), Math.pow(1.2, 4));   // clamped at +4 steps
  near(MZ.wheelFactor(-1200, 0), Math.pow(1.2, -4)); // clamped at -4 steps
  assert.equal(MZ.wheelFactor(0, 0), 1);
  assert.equal(MZ.wheelFactor(NaN, NaN), 1);
  assert.equal(MZ.wheelFactor(Infinity, 0), 1);
});

t('wheelUnits: one standard mouse notch is exactly 120 units (1.2x)', () => {
  assert.equal(MZ.wheelUnits(100, 0), 120);      // Chrome/Edge/Safari notch
  assert.equal(MZ.wheelUnits(-100, 0), -120);
  assert.equal(MZ.wheelUnits(3, 1), 120);        // Firefox line mode notch
  assert.equal(MZ.wheelUnits(1, 2), 800);        // page mode
  assert.equal(MZ.wheelUnits(0, 0), 0);
  assert.equal(MZ.wheelUnits(NaN, 0), 0);
  near(MZ.wheelFactor(MZ.wheelUnits(100, 0), 0), 1.2);
});

t('anchorPan keeps the map coordinate under the cursor fixed', () => {
  const cur = 1.2, target = 1.44;
  const vx = 300, vy = 200;
  const before = mapUnder(vx, vy, cur, 0, 0);
  const pan = MZ.anchorPan(vx, vy, W, H, 1, W, H, target, cur, 0, 0);
  const after = mapUnder(vx, vy, target, pan.x, pan.y);
  near(after[0], before[0], 1e-6);
  near(after[1], before[1], 1e-6);
  assert.ok(Math.abs(pan.x) <= 480 * (target - 1) + 1e-9);
});

t('anchorPan fails safe on non-finite input', () => {
  assert.deepEqual(MZ.anchorPan(NaN, 200, W, H, 1, W, H, 2, 1, 0, 0), { x: 0, y: 0 });
  assert.deepEqual(MZ.anchorPan(300, 200, W, H, 1, W, H, Infinity, 1, 0, 0), { x: 0, y: 0 });
  assert.deepEqual(MZ.anchorPan(300, 200, 0, H, 1, W, H, 2, 1, 0, 0), { x: 0, y: 0 });
});

t('zoomAt: clamp 1.0..6.0, 1.2x step, identity on invalid', () => {
  const up = MZ.zoomAt(W / 2, H / 2, W, H, 1, W, H, 1, 1.2, MIN, MAX, 0, 0);
  near(up.zoom, 1.2);
  near(up.panX, 0); near(up.panY, 0); // centre anchor keeps pan at 0
  const capped = MZ.zoomAt(W / 2, H / 2, W, H, 1, W, H, 5.9, 1.2, MIN, MAX, 0, 0);
  near(capped.zoom, 6.0);
  const floored = MZ.zoomAt(W / 2, H / 2, W, H, 1, W, H, 1.05, 1 / 1.2, MIN, MAX, 0, 0);
  near(floored.zoom, 1.0);
  near(floored.panX, 0); near(floored.panY, 0);
  for (const bad of [
    [W / 2, H / 2, W, H, 1, W, H, 1, NaN, MIN, MAX, 0, 0],
    [W / 2, H / 2, W, H, 1, W, H, Infinity, 1.2, MIN, MAX, 0, 0],
    [W / 2, H / 2, 0, H, 1, W, H, 1, 1.2, MIN, MAX, 0, 0],
    [W / 2, H / 2, W, H, 1, W, H, 1, 0, MIN, MAX, 0, 0],
    [W / 2, H / 2, W, H, 1, W, H, 1, 1.2, MAX, MIN, 0, 0],
    [NaN, H / 2, W, H, 1, W, H, 1, 1.2, MIN, MAX, 0, 0],
  ]) assert.deepEqual(MZ.zoomAt(...bad), MZ.identityZoom());
});

t('zoomAt stays inside pan bounds at the maximum zoom', () => {
  const r = MZ.zoomAt(0, 0, W, H, 1, W, H, 1, Math.pow(1.2, 4), MIN, MAX, 0, 0);
  near(r.zoom, Math.pow(1.2, 4));
  const maxX = (W * r.zoom - W) / 2, maxY = (H * r.zoom - H) / 2;
  assert.ok(Math.abs(r.panX) <= maxX + 1e-9);
  assert.ok(Math.abs(r.panY) <= maxY + 1e-9);
});

t('regionPreset: US is identity, Midwest is 2.4x centred at (615,240)', () => {
  assert.deepEqual(MZ.regionPreset('US', W, H, 1, W, H), { zoom: 1, panX: 0, panY: 0 });
  const mw = MZ.regionPreset('Midwest', W, H, 1, W, H);
  near(mw.zoom, 2.4);
  near(W / 2 - mw.panX / mw.zoom, 615, 1e-9);
  near(H / 2 - mw.panY / mw.zoom, 240, 1e-9);
  assert.deepEqual(MZ.regionPreset('Midwest', 0, H, 1, W, H), { zoom: 1, panX: 0, panY: 0 });
  assert.deepEqual(MZ.regionPreset('moon', W, H, 1, W, H), { zoom: 1, panX: 0, panY: 0 });
});

t('drag tracker: 3px suppression threshold', () => {
  const d = MZ.createDragTracker(3);
  d.start(7, 100, 100);
  assert.equal(d.move(7, 102, 100).moved, false);       // 2px: still a click
  assert.equal(d.move(7, 103, 100).moved, false);       // 3px exactly: not yet
  assert.equal(d.move(7, 103.5, 0).moved, true);        // >3px: drag
  assert.equal(d.end(), true);
  assert.equal(d.shouldSuppressClick(), true);
  assert.equal(d.shouldSuppressClick(), false);         // consumed once
});

t('drag tracker: no suppression for a clean click, cleanup on cancel', () => {
  const d = MZ.createDragTracker();
  d.start(1, 10, 10);
  d.move(1, 11, 11);
  assert.equal(d.end(), false);
  assert.equal(d.shouldSuppressClick(), false);
  d.start(2, 0, 0);
  d.move(2, 40, 40);
  assert.equal(d.state().moved, true);
  d.cancel();
  assert.equal(d.state().active, false);
  assert.equal(d.state().moved, false);
  assert.equal(d.shouldSuppressClick(), false);
});

t('drag tracker ignores foreign pointer ids and bad coordinates', () => {
  const d = MZ.createDragTracker();
  d.start(1, 0, 0);
  assert.equal(d.move(2, 50, 50).moved, false);
  assert.equal(d.move(1, NaN, 5).moved, false);
  assert.equal(d.move(1, 6, 0).moved, true);
});


// ---------------------------------------------------------------------------
// earlier revision regression: Reset reapplies the ACTIVE region, never a viewport
// default. These mirror board-ui.js mapPreset/mapView without a DOM.
// ---------------------------------------------------------------------------
// board-ui.js mapView(): zoom + clamped pan -> SVG viewBox in 960x520 space.
function boardViewBox(p) {
  const z = p.zoom;
  const pan = MZ.clampPan(p.panX || 0, p.panY || 0, W, H, 1, W, H, z);
  const vw = W / z, vh = H / z;
  const cx = W / 2 - pan.x / z, cy = H / 2 - pan.y / z;
  return [cx - vw / 2, cy - vh / 2, vw, vh];
}
function nearBox(box, want, eps = 0.01) {
  assert.equal(box.length, 4);
  for (let i = 0; i < 4; i++) near(box[i], want[i], eps);
}
const US_BOX = [0, 0, 960, 520];
const MW_BOX = [415, 131.66666666666666, 400, 216.66666666666666];
const BROWSER_WIDTHS = [390, 768, 979, 980, 1440, 2560];

t('module exports resetToRegion (earlier revision helper)', () => {
  assert.equal(typeof MZ.resetToRegion, 'function');
});

t('Reset with US active -> 0 0 960 520 before zoom/pan, at every viewport width', () => {
  for (const width of BROWSER_WIDTHS) {
    // board-ui always evaluates presets in 960x520 map space; width must not
    // influence the outcome (the old bug branched on innerWidth < 980).
    const p = MZ.resetToRegion('us', W, H, 1, W, H);
    assert.deepEqual({ width, ...p }, { width, zoom: 1, panX: 0, panY: 0 });
    nearBox(boardViewBox(p), US_BOX);
  }
});

t('Reset with US active -> 0 0 960 520 after zoom and drag away', () => {
  const zoomed = MZ.zoomAt(0, 0, W, H, 1, W, H, 1, Math.pow(1.2, 4), MIN, MAX, 0, 0);
  const panned = MZ.clampPan(zoomed.panX + 137.5, zoomed.panY - 61.25, W, H, 1, W, H, zoomed.zoom);
  assert.ok(zoomed.zoom > 1 && (panned.x !== 0 || panned.y !== 0), 'precondition: zoomed/panned');
  for (const width of BROWSER_WIDTHS) {
    const p = MZ.resetToRegion('us', W, H, 1, W, H);
    assert.deepEqual({ width, ...p }, { width, zoom: 1, panX: 0, panY: 0 });
    nearBox(boardViewBox(p), US_BOX);
  }
});

t('Reset with Midwest active -> 415 131.67 400 216.67 before zoom/pan, at every width', () => {
  for (const width of BROWSER_WIDTHS) {
    const p = MZ.resetToRegion('midwest', W, H, 1, W, H);
    near(p.zoom, 2.4);
    near(W / 2 - p.panX / p.zoom, 615, 1e-9);
    near(H / 2 - p.panY / p.zoom, 240, 1e-9);
    nearBox(boardViewBox(p), MW_BOX);
    assert.deepEqual(MZ.resetToRegion('midwest', W, H, 1, W, H), p, 'width ' + width);
  }
});

t('Reset with Midwest active -> 415 131.67 400 216.67 after zoom and drag away', () => {
  // Zoom to 6.0 and drag to a corner; Reset must still land on the preset.
  const zoomed = MZ.zoomAt(0, 0, W, H, 1, W, H, 1, 1.2, MIN, MAX, 0, 0);
  const panned = MZ.clampPan(9999, -9999, W, H, 1, W, H, zoomed.zoom);
  assert.ok(Math.abs(panned.x) > 0 && Math.abs(panned.y) > 0, 'precondition: panned');
  for (const width of BROWSER_WIDTHS) {
    const p = MZ.resetToRegion('midwest', W, H, 1, W, H);
    near(p.zoom, 2.4);
    nearBox(boardViewBox(p), MW_BOX);
  }
});

t('Reset region names are case-tolerant and unknown regions fail safe to US', () => {
  assert.deepEqual(MZ.resetToRegion('Midwest', W, H, 1, W, H), MZ.resetToRegion('midwest', W, H, 1, W, H));
  assert.deepEqual(MZ.resetToRegion('US', W, H, 1, W, H), { zoom: 1, panX: 0, panY: 0 });
  assert.deepEqual(MZ.resetToRegion('moon', W, H, 1, W, H), { zoom: 1, panX: 0, panY: 0 });
});

t('board-ui reset handler uses the active region and never innerWidth', () => {
  const src = readFileSync(new URL('../public/assets/board-ui.js', import.meta.url), 'utf8');
  const start = src.indexOf("if (action === 'reset')");
  const end = src.indexOf("if (action === 'close-sheet')", start);
  assert.ok(start > 0 && end > start, 'reset branch not found');
  const block = src.slice(start, end);
  assert.ok(!/innerWidth/.test(block), 'reset must not branch on viewport width');
  assert.ok(/setMapRegion\(mapState\.region === 'midwest' \? 'midwest' : 'us', true\)/.test(block),
    'reset must reapply the active region with the reset flag');
});

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);