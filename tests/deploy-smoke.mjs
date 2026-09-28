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

const failures = [];
const check = (label, ok, detail) => {
  const mark = ok ? 'ok  ' : 'FAIL';
  console.log(`${mark} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push(label);
};

async function statusOf(path) {
  try {
    const res = await fetch(`${origin}${path}`, { redirect: 'manual' });
    return { status: res.status, location: res.headers.get('location') };
  } catch (error) {
    return { status: 0, error: error.message };
  }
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
}

// The trailing-slash form must be served by an upstream, not 404 at the edge.
for (const path of routes) {
  const res = await statusOf(`${path}/`);
  check(
    `${path}/`,
    res.status === 200,
    `expected 200, got ${res.status}${res.error ? ` (${res.error})` : ''}`,
  );
}

console.log(`\n${routes.length * 2 + 1} checks, ${failures.length} failed`);
if (failures.length) {
  console.error(`\nFailed: ${failures.join(', ')}`);
  console.error(
    'A 404 on every app path with a 200 at the root usually means the deployment is stale, ' +
      'or the project is not linked to this repository, so the rewrites in vercel.json are not in effect.',
  );
  process.exitCode = 1;
} else {
  console.log('Deployment matches routes.json.');
}
