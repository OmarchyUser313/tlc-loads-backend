import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const headers = readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');

test('B25-1 conservative security headers are present', () => {
  for (const line of [
    'X-Content-Type-Options: nosniff',
    'X-Frame-Options: DENY',
    'Referrer-Policy: strict-origin-when-cross-origin',
    'Strict-Transport-Security: max-age=31536000; includeSubDomains',
    'Permissions-Policy: camera=(), microphone=(), geolocation=()',
  ]) assert.ok(headers.includes(line), 'missing: ' + line);
  assert.ok(headers.trimStart().startsWith('/*'), 'wildcard rule present');
});

test('B25-2 no blocking Content-Security-Policy is added', () => {
  assert.equal(/Content-Security-Policy/i.test(headers), false);
});

test('B25-3 resize logic only switches on desktop-to-mobile crossing', () => {
  const src = readFileSync(new URL('../public/assets/board-ui.js', import.meta.url), 'utf8');
  assert.ok(src.includes('var userPickedView = false;'));
  assert.ok(src.includes('var wasWide = innerWidth >= 980;'));
  assert.ok(src.includes('wasWide && !nowWide && !userPickedView && state.view === \'table\''));
  assert.ok(src.includes('wasWide = nowWide;'));
  assert.equal(/innerWidth < 980 && state\.view === 'table'/.test(src), false);
});
