import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifyUpstream, deepPathOk, isRedirectTo, isRetryableStatus, isShellNotFound } from './smoke-logic.mjs';

const origin = 'https://ecosystem-shell.vercel.app';

test('a bare path redirects only to its exact trailing-slash form', () => {
  assert.equal(isRedirectTo({ status: 307, location: '/pulse/' }, '/pulse/', origin), true);
  assert.equal(
    isRedirectTo({ status: 307, location: `${origin}/pulse/` }, '/pulse/', origin),
    true,
  );
  assert.equal(isRedirectTo({ status: 307, location: '/pulse/elsewhere/' }, '/pulse/', origin), false);
  assert.equal(isRedirectTo({ status: 200, location: '/pulse/' }, '/pulse/', origin), false);
  assert.equal(isRedirectTo({ status: 0 }, '/pulse/', origin), false);
});

test('two transport failures are not a healthy rewrite', () => {
  assert.equal(deepPathOk({ status: 0 }, { status: 0 }), false);
  assert.equal(deepPathOk({ status: 0 }, { status: 200 }), false);
  assert.equal(deepPathOk({ status: 200 }, { status: 0 }), false);
  assert.equal(deepPathOk({ status: 404 }, { status: 404 }), true);
  assert.equal(deepPathOk({ status: 200 }, { status: 200 }), true);
});

test('upstream failures are classified so guidance matches the cause', () => {
  assert.equal(classifyUpstream({ status: 200 }), 'ok');
  assert.equal(classifyUpstream({ status: 0, error: 'timeout' }), 'transport');
  assert.equal(classifyUpstream({ status: 307, location: '/login' }), 'redirect');
  assert.equal(classifyUpstream({ status: 503 }), 'server');
  assert.equal(classifyUpstream({ status: 429 }), 'throttled');
  assert.equal(classifyUpstream({ status: 404 }), 'missing');
  assert.equal(classifyUpstream({ status: 410 }), 'missing');
  assert.equal(classifyUpstream({ status: 401 }), 'blocked');
  assert.equal(classifyUpstream({ status: 403 }), 'blocked');
  assert.equal(classifyUpstream({ status: 451 }), 'blocked');
});

test('only transient HTTP failures are retried', () => {
  assert.equal(isRetryableStatus(0), true);
  assert.equal(isRetryableStatus(429), true);
  assert.equal(isRetryableStatus(500), true);
  assert.equal(isRetryableStatus(503), true);
  assert.equal(isRetryableStatus(200), false);
  assert.equal(isRetryableStatus(307), false);
  assert.equal(isRetryableStatus(404), false);
  assert.equal(isRetryableStatus(401), false);
  assert.equal(isRetryableStatus(403), false);
  assert.equal(isRetryableStatus(451), false);
});

test('the shell 404 page is recognised despite whitespace differences', () => {
  const page = '<h1>Page not found</h1>\n';
  assert.equal(isShellNotFound({ status: 404, text: page }, page), true);
  assert.equal(isShellNotFound({ status: 404, text: `  ${page.trim()}  ` }, page), true);
  assert.equal(isShellNotFound({ status: 404, text: 'NOT_FOUND\nlhr1::abc' }, page), false);
  assert.equal(isShellNotFound({ status: 404 }, page), false);
  assert.equal(isShellNotFound({ status: 404, text: page }, undefined), false);
});
