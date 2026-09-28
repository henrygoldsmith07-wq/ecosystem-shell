import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// One level up from tests/ is this repository's root. See the note in
// storage-collision.test.mjs; new URL() resolves against this file's directory.
const root = fileURLToPath(new URL('../', import.meta.url));

const manifest = JSON.parse(await readFile(join(root, 'routes.json'), 'utf8'));
const vercel = JSON.parse(await readFile(join(root, 'vercel.json'), 'utf8'));
const indexHtml = await readFile(join(root, 'index.html'), 'utf8');

const host = (destination) => /^https:\/\/([^/]+)/u.exec(destination)?.[1];
const sources = (rules) => new Set(rules.map((r) => r.source));

test('routes.json and vercel.json name the same upstream for every route', () => {
  const rewrites = new Map(vercel.rewrites.map((r) => [r.source, r.destination]));

  for (const route of manifest.routes) {
    const fromManifest = route.upstream.replace(/^https:\/\//u, '');
    const destination = rewrites.get(`${route.path}/:path*`);
    assert.ok(
      destination,
      `vercel.json has no wildcard rewrite for ${route.path}; the manifest route is unroutable`,
    );
    assert.equal(
      host(destination),
      fromManifest,
      `${route.id} points at a different upstream in vercel.json than in routes.json`,
    );
  }
});

test('every manifest path is redirected to its trailing-slash form', () => {
  const redirects = sources(vercel.redirects);
  for (const route of manifest.routes) {
    assert.ok(
      redirects.has(route.path),
      `${route.path} does not redirect to ${route.path}/; assets resolve relative and would 404`,
    );
  }
});

test('each route covers its bare, slash and wildcard forms consistently', () => {
  const rewrites = sources(vercel.rewrites);

  for (const route of manifest.routes) {
    const { path } = route;
    // The bare form is handled by the redirect, except for preserved-prefix
    // apps, which carry APP_BASE_PATH and so need the bare rewrite too.
    if (route.prefixMode === 'preserved') {
      assert.ok(rewrites.has(path), `${path} (preserved) needs a bare rewrite`);
      assert.equal(
        route.basePath,
        path,
        `${route.id} basePath must equal its path so generated assets keep the prefix`,
      );
    } else {
      assert.equal(
        rewrites.has(path),
        false,
        `${path} (stripped) must not have a bare rewrite; the redirect handles it`,
      );
    }
    assert.ok(rewrites.has(`${path}/`), `${path}/ rewrite is missing`);
    assert.ok(rewrites.has(`${path}/:path*`), `${path}/:path* rewrite is missing`);
  }
});

test('preserved-prefix rewrites carry their base path, stripped ones do not', () => {
  const bySource = new Map(vercel.rewrites.map((r) => [r.source, r.destination]));

  for (const route of manifest.routes) {
    const destination = bySource.get(`${route.path}/:path*`);
    const upstream = route.upstream.replace(/\/$/u, '');
    const expected =
      route.prefixMode === 'preserved'
        ? `${upstream}${route.path}/:path*`
        : `${upstream}/:path*`;
    assert.equal(destination, expected, `${route.id} wildcard destination does not match its prefix mode`);
  }
});

test('no rewrite destination is left with an unresolved :path parameter', () => {
  for (const { source, destination } of vercel.rewrites) {
    const wildcards = destination.split('/:').length - 1;
    assert.equal(
      wildcards,
      source.split('/:').length - 1,
      `${source} -> ${destination} does not pass :path* through to the upstream`,
    );
  }
});

test('index.html links exactly the routes in the manifest', () => {
  const linked = [...indexHtml.matchAll(/href="(\/[a-z-]+)\/"/gu)].map((m) => m[1]);
  const declared = manifest.routes.map((r) => r.path);

  assert.deepEqual(
    [...linked].sort(),
    [...declared].sort(),
    'the landing page and the route manifest disagree about which apps are routed',
  );
  assert.equal(new Set(linked).size, linked.length, 'index.html links a path twice');
});

test('no two routes overlap, so routing stays deterministic', () => {
  const paths = manifest.routes.map((r) => r.path);
  for (const a of paths) {
    for (const b of paths) {
      if (a === b) continue;
      assert.ok(
        !(b.startsWith(`${a}/`)),
        `${b} is nested under ${a}; prefix matching would make the winner depend on rule order`,
      );
    }
  }
});
