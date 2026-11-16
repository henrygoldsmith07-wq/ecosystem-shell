// Smoke test a deployed shell against the live origin.
//
// The unit tests prove the routing table is internally consistent. They cannot
// prove the deployment matches it: the rewrites are applied by Vercel at the
// edge, and a stale or mislinked deployment serves the right index.html with
// every app path 404ing, which no local test can see.
//
//   node tests/deploy-smoke.mjs [origin]
//
// Defaults to the production origin. Exits non-zero on the first failure, so it
// is usable as a release gate as well as a manual check.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const DEFAULT_ORIGIN = 'https://ecosystem-shell.vercel.app';

const origin = (process.argv[2] ?? DEFAULT_ORIGIN).replace(/\/$/u, '');
const manifest = JSON.parse(await readFile(join(root, 'routes.json'), 'utf8'));
const routes = manifest.routes.map((r) => r.path);

// Count what was actually checked rather than recomputing it: the arithmetic
// drifted once already and silently under-reported the total.
let checked = 0;
const failures = [];
const check = (label, ok, detail) => {
  checked += 1;
  const mark = ok ? 'ok  ' : 'FAIL';
  console.log(`${mark} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(label);
};

// Vercel rate-limits bursts per client, and a rapid sequence of requests can
// come back as a connection failure rather than a status. Space the requests
// so a reported failure means a real failure.
const THROTTLE_MS = 400;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One fetch helper serves both shell paths and upstream URLs. Status 0 means a
// transport error, which the upstream probe retries once below.
async function fetchStatus(url) {
  try {
    const res = await fetch(url, { redirect: 'manual' });
    return { status: res.status, location: res.headers.get('location') };
  } catch (error) {
    return { status: 0, error: error.cause?.message ?? error.message };
  }
}

const statusOf = (path) => fetchStatus(`${origin}${path}`);

// Probe a URL for reachability, retrying once on a transport error.
async function probe(url) {
  let last;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    last = await fetchStatus(url);
    if (last.status !== 0) return last;
    if (attempt === 0) await wait(1200);
  }
  return last;
}

console.log(`Deployment smoke test against ${origin}\n`);

// The landing page must be served from this origin.
const rootRes = await statusOf('/');
check('/', rootRes.status === 200, `expected 200, got ${rootRes.status}${rootRes.error ? ` (${rootRes.error})` : ''}`);

// The bare path must redirect to the trailing-slash form.
for (const path of routes) {
  const res = await statusOf(path);
  const redirects = res.status >= 300 && res.status < 400 && (res.location ?? '').includes(`${path}/`);
  check(`${path}`, redirects, `expected a redirect to ${path}/, got ${res.status}${res.location ? ` -> ${res.location}` : ''}`);
  await wait(THROTTLE_MS);
}

// The trailing-slash form must be served by an upstream, not 404 at the edge.
for (const path of routes) {
  const res = await statusOf(`${path}/`);
  check(
    `${path}/`,
    res.status === 200,
    `expected 200, got ${res.status}${res.error ? ` (${res.error})` : ''}`,
  );
  await wait(THROTTLE_MS);
}

// A nested path must be carried by the wildcard rewrite through to an upstream,
// not fall through to a 404 at the edge. The redirect source is the bare path
// only, so this checks the rewrite, not a redirect. Two routes are enough of a
// cheap representative sample; the local tests check every route's rewrite.
for (const path of routes.slice(0, 2)) {
  const res = await statusOf(`${path}/some/deep/path`);
  check(
    `${path}/some/deep/path`,
    res.status !== 404,
    `expected a proxied response, got ${res.status} (the rewrite may not carry :path* through)`,
  );
  await wait(THROTTLE_MS);
}

// Every upstream must answer before the shell is considered healthy. A stale
// hostname here is the failure that matters most: the shell config stays
// internally consistent, every local test passes, and users still get a 404.
console.log('\nUpstreams\n');
for (const route of manifest.routes) {
  const res = await probe(`${route.upstream}/`);
  const flag = route.status === 'unverified' ? ' (unverified)' : '';
  check(
    `${route.id}${flag}`,
    res.status === 200,
    `expected 200 from ${route.upstream}, got ${res.status}`,
  );
  await wait(THROTTLE_MS);
}

console.log(`\n${checked} checks, ${failures.length} failed`);
if (failures.length) {
  console.error(`\nFailed: ${failures.join(', ')}`);
  console.error(
    'A 404 on every app path with a 200 at the root usually means the deployment is stale, ' +
      'or the project is not linked to this repository, so the rewrites in vercel.json are not in effect.',
  );
  console.error(
    'An upstream 404 means the hostname in routes.json no longer exists. Vercel project ' +
      'URLs change when a project is renamed or redeployed; update routes.json and vercel.json.',
  );
  process.exitCode = 1;
} else {
  console.log('Deployment matches routes.json.');
}
