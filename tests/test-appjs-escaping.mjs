import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = readFileSync(join(root, 'public/assets/app.js'), 'utf8');
const html = readFileSync(join(root, 'public/index.html'), 'utf8');

class StubNode {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this._text = '';
    this._value = '';
  }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set value(v) { this._value = String(v); }
  get value() { return this._value; }
  appendChild(c) { this.children.push(c); return c; }
}

function extractSetLoadOptions() {
  const m = app.match(/  function setLoadOptions\(sel, firstLabel, list\) \{([\s\S]*?)\n  \}/);
  assert.ok(m, 'setLoadOptions helper missing');
  const created = [];
  const doc = {};
  const makeEl = tag => { created.push(String(tag)); return new StubNode(tag); };
  const rateText = l => '$' + String(l.rate || 0);
  const fn = new Function('document', 'rateText', 'makeEl',
    'return function setLoadOptions(sel, firstLabel, list) {' + m[1] + '\n}')(doc, rateText, makeEl);
  return { fn, created };
}

test('B32-1 all three option renderers use the DOM-node helper', () => {
  assert.equal(app.includes('setLoadOptions(sel, "No load — the operator fee", loads)'), true);
  assert.equal(app.includes('setLoadOptions(sel, DEP_TEXT.choose, eligible)'), true);
  assert.equal(app.includes('setLoadOptions(sel, "No approved load selected", approvedLoads)'), true);
  assert.equal(/sel\.innerHTML\s*=\s*'<option/.test(app), false);
  assert.equal(/<option value="' \+ l\.id/.test(app), false);
  assert.equal(/insertAdjacentHTML/.test(app), false);
});

test('B32-2 malicious load fields create text, never elements or attributes', () => {
  const { fn, created } = extractSetLoadOptions();
  const sel = new StubNode('select');
  const evil = {
    id: '"><script>x</script>',
    origin: '<img src=x onerror=alert(1)>',
    dest: "&'\"<>",
    rate: '<b>999</b>',
  };
  fn(sel, 'Choose', [evil]);

  assert.equal(sel.children.length, 2);
  assert.deepEqual(created, ['option', 'option']);
  const opt = sel.children[1];
  assert.equal(opt.tagName, 'OPTION');
  assert.equal(opt.children.length, 0);
  assert.equal(opt.value, evil.id);
  assert.equal(opt.textContent.includes('<img src=x onerror=alert(1)>'), true);
  assert.equal(opt.value.includes("<script>x</script>"), true);
  assert.equal(opt.textContent.includes("&'\"<>"), true);
  assert.equal(/\/option/.test(opt.textContent), false);
});

test('B32-3 remaining app.js/index.html markup sinks carry no dynamic fields', () => {
  // QR markup is library-generated; rule rewrites and the escrow panel use
  // only static approved strings. No API field is interpolated.
  assert.equal(/qr\.createSvgTag/.test(app), true);
  assert.equal(/el\.innerHTML = ""/.test(app), true);
  assert.equal(/mount\.innerHTML = ""/.test(app), true);
  assert.equal(/innerHTML|insertAdjacentHTML|outerHTML|document\.write/.test(html), false);
});
