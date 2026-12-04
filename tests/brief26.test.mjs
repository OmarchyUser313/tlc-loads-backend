import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/assets/styles.css', import.meta.url), 'utf8');
const mobileStart = css.indexOf('@media(max-width:979px)');
const mobile = css.slice(mobileStart, css.indexOf('\n}', mobileStart) + 2);

test('B26-1 desktop keeps clip + sticky th at top 52px', () => {
  const desktop = css.slice(0, mobileStart);
  assert.ok(desktop.includes('.tablewrap{overflow-x:clip}'));
  assert.ok(/th\{[^}]*position:sticky;top:52px;z-index:5/.test(desktop));
});

test('B26-2 mobile neutralizes sticky th inside the overflow container', () => {
  assert.ok(mobile.includes('.tablewrap{overflow-x:auto;-webkit-overflow-scrolling:touch}'));
  assert.ok(mobile.includes('.tablewrap th{position:static;top:auto}'));
  assert.equal(/position:sticky;top:52px/.test(mobile), false);
});

test('B26-3 no public copy file lost the position-3 layout guarantees', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('BTC escrow is not live'));
  assert.equal(/Escrow is live/i.test(html), false);
  assert.equal(new RegExp('LL' + 'C').test(html), false);
});
