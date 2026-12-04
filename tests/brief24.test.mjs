import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet as listGet } from '../functions/api/admin/posts/index.js';
import { onRequestGet as itemGet } from '../functions/api/admin/posts/[id].js';

const expected = { error: 'Method not allowed' };

async function check(fn, label) {
  const res = await fn();
  assert.equal(res.status, 405, label + ' status');
  assert.equal(res.headers.get('Content-Type'), 'application/json', label + ' content type');
  assert.equal(res.headers.get('Allow'), 'POST', label + ' allow header');
  assert.equal(res.headers.get('Cache-Control'), 'no-store', label + ' cache control');
  assert.deepEqual(await res.json(), expected, label + ' exact JSON body');
}

test('B24-1 GET /api/admin/posts is an explicit POST-only 405', async () => {
  await check(listGet, 'list');
});

test('B24-2 GET /api/admin/posts/:id is an explicit POST-only 405', async () => {
  await check(itemGet, 'item');
});

test('B24-3 no Content-Security-Policy header is added in this brief', () => {
  const res = listGet();
  assert.equal(res.headers.get('Content-Security-Policy'), null);
});
