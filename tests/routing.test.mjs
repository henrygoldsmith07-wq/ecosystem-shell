import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// One level up from tests/ is this repository's root. See the note in
// storage-collision.test.mjs; new URL() resolves against this file's directory.
const root = fileURLToPath(new URL('../', import.meta.url));

const vercelText = await readFile(join(root, 'vercel.json'), 'utf8');
const manifest = JSON.parse(await readFile(join(root, 'routes.json'), 'utf8'));
const vercel = JSON.parse(vercelText);
const indexHtml = await readFile(join(root, 'index.html'), 'utf8');

// The top-level properties vercel.json accepts. JSON has no comment syntax, so
// the natural place to annotate a config is a "//key" entry, and that looks
// harmless. It is not: the Vercel schema sets additionalProperties false, so an
// unknown key is rejected and the deployment fails. This list is the guard.
const ALLOWED_TOP_LEVEL = new Set([
  '$schema', 'framework', 'installCommand', 'buildCommand', 'devCommand',
  'outputDirectory', 'publicDirectory', 'redirects', 'rewrites', 'headers',
  'cleanUrls', 'trailingSlash', 'images', 'crons', 'functions', 'regions',
  'build', 'git', 'github', 'scopes', 'env', 'ignoreCommand', 'includeFiles',
  'excludeFiles', 'alias', 'version', 'bunVersion', 'ssoProtection',
  'passwordProtection', 'protectionBypass', 'autoExposeSystemEnvs',
  'systemEnvironmentVars', 'attestations',
]);

test('vercel.json uses only properties the Vercel schema accepts', () => {
  const unknown = Object.keys(vercel).filter((k) => !ALLOWED_TOP_LEVEL.has(k));
  assert.deepEqual(
    unknown,
    [],
    `unknown vercel.json key(s): ${unknown.join(', ')}; the schema rejects unknown properties and the deploy fails`,
  );
});

test('vercel.json declares no comment-like keys', () => {
  // A "//" key reads as a comment but is a hard config error. Note it in the
  // README instead, where prose is allowed.
  for (const key of Object.keys(vercel)) {
    assert.ok(
      !key.startsWith('//') && !key.startsWith('#'),
      `vercel.json contains the comment-like key "${key}"; the Vercel schema will reject it`,
    );
  }
});

test('vercel.json parses as strict JSON with no duplicate keys', () => {
  // A duplicated key silently keeps the last value, which once turned a
  // "rewrites" array into a second "redirects" and dropped every rewrite.
  // JSON.parse cannot detect this, so count the keys textually.
  const topLevelKeys = [...vercelText.matchAll(/^ {2}"([^"]+)":/gmu)].map((m) => m[1]);
  const dupes = topLevelKeys.filter((k, i) => topLevelKeys.indexOf(k) !== i);
  assert.deepEqual([...new Set(dupes)], [], `duplicate top-level key(s) in vercel.json: ${[...new Set(dupes)].join(', ')}`);
});

test('vercel.json keeps its $schema so editors can validate it', () => {
  assert.equal(vercel.$schema, 'https://openapi.vercel.sh/vercel.json');
});

const host = (destination) => /^https:\/\/([^/]+)/u.exec(destination)?.[1];
const sources = (rules) => new Set(rules.map((r) => r.source));

test('routes.json is well-formed: unique ids and paths, https upstreams, known prefix modes', () => {
  const ids = manifest.routes.map((r) => r.id);
  const paths = manifest.routes.map((r) => r.path);
  assert.equal(new Set(ids).size, ids.length, 'duplicate route id(s) in routes.json');
  assert.equal(new Set(paths).size, paths.length, 'duplicate route path(s) in routes.json');

  for (const route of manifest.routes) {
    // The same shape the index.html link test and the redirect sources assume.
    assert.match(
      route.path,
      /^\/[a-z-]+$/u,
      `${route.id ?? '(missing id)'} has path ${JSON.stringify(route.path)}; paths are /lowercase-hyphen`,
    );
    assert.match(
      route.upstream,
      /^https:\/\/[^/]+\/?$/u,
      `${route.id} upstream must be an https origin, got ${JSON.stringify(route.upstream)}`,
    );
    assert.ok(
      route.prefixMode === 'stripped' || route.prefixMode === 'preserved',
      `${route.id} has prefixMode ${JSON.stringify(route.prefixMode)}; only "stripped" and "preserved" are known`,
    );
  }
});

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
  const redirects = new Map(vercel.redirects.map((r) => [r.source, r.destination]));
  for (const route of manifest.routes) {
    assert.ok(
      redirects.has(route.path),
      `${route.path} does not redirect to ${route.path}/; assets resolve relative and would 404`,
    );
    assert.equal(
      redirects.get(route.path),
      `${route.path}/`,
      `${route.path} must redirect to its trailing-slash form, not ${redirects.get(route.path)}`,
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

test('vercel.json declares no routing rules outside the manifest', () => {
  // The per-route tests above prove every manifest route is covered; this one
  // proves the converse, so a leftover rule for a removed or renamed app
  // cannot linger and route traffic the manifest no longer describes.
  const expectedRedirects = manifest.routes.map((r) => r.path).sort();
  const expectedRewrites = manifest.routes
    .flatMap((r) => [`${r.path}/`, `${r.path}/:path*`].concat(r.prefixMode === 'preserved' ? [r.path] : []))
    .sort();
  const actualRedirects = vercel.redirects.map((r) => r.source).sort();
  const actualRewrites = vercel.rewrites.map((r) => r.source).sort();

  assert.deepEqual(
    actualRedirects,
    expectedRedirects,
    'vercel.json redirects do not match the manifest routes exactly',
  );
  assert.deepEqual(
    actualRewrites,
    expectedRewrites,
    'vercel.json rewrites do not match the manifest routes exactly',
  );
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
