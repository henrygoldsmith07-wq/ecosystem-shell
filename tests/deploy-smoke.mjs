// Smoke test a deployed shell against the live origin.
//
// The unit tests prove the routing table is internally consistent. They cannot
// prove the deployment matches it: the rewrites are applied by Vercel at the
// edge, and a stale or mislinked deployment serves the right index.html with
// every app path 404ing, which no local test can see.
//
//   node tests/deploy-smoke.mjs [origin]
//
// Defaults to the production origin. Reports every failure and exits non-zero
// if any check failed, so it is usable as a release gate and a manual check.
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
// Keep the group so the closing guidance can name the actual cause instead of
// printing every possible diagnosis for every failure.
const check = (label, ok, detail, group) => {
  checked += 1;
  const mark = ok ? 'ok  ' : 'FAIL';
  console.log(`${mark} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures.push({ label, group });
};

// Vercel rate-limits bursts per client, and a rapid sequence of requests can
// come back as a connection failure rather than a status. Space the requests
// so a reported failure means a real failure.
const THROTTLE_MS = 400;
// A hung upstream must fail the gate, not hang it forever.
const REQUEST_TIMEOUT_MS = 10_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// One fetch helper serves both shell paths and upstream URLs. Status 0 means a
// transport error or timeout, which the upstream probe retries once below.
async function fetchStatus(url, withBody = false) {
  try {
    const res = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    return {
      status: res.status,
      location: res.headers.get('location'),
      ...(withBody ? { text: await res.text() } : {}),
    };
  } catch (error) {
    return { status: 0, error: error.cause?.message ?? error.message };
  }
}

const statusOf = (path, withBody = false) => fetchStatus(`${origin}${path}`, withBody);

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

// The landing page must be served from this origin. A 200 alone is not enough:
// a stale or mislinked project can answer with a generic error page, so check
// that the document is actually ours.
const rootRes = await statusOf('/', true);
check('/', rootRes.status === 200, `expected 200, got ${rootRes.status}${rootRes.error ? ` (${rootRes.error})` : ''}`, 'origin');
check(
  'landing page content',
  rootRes.status === 200 && (rootRes.text ?? '').includes('<h1>Ruflo</h1>'),
  'expected the Ruflo landing page, not an error page',
  'content',
);

// The bare path must redirect to exactly its trailing-slash form. A loose
// "contains" check would accept a redirect to some other path that happens to
// include this one, so compare the whole location.
for (const path of routes) {
  const res = await statusOf(path);
  const target = `${path}/`;
  const location = res.location ?? '';
  const redirects =
    res.status >= 300 && res.status < 400 && (location === target || location === `${origin}${target}`);
  check(`${path}`, redirects, `expected a redirect to ${target}, got ${res.status}${location ? ` -> ${location}` : ''}`, 'redirect');
  await wait(THROTTLE_MS);
}

// The trailing-slash form must be served by an upstream, not 404 at the edge.
for (const path of routes) {
  const res = await statusOf(`${path}/`);
  check(
    `${path}/`,
    res.status === 200,
    `expected 200, got ${res.status}${res.error ? ` (${res.error})` : ''}`,
    'app',
  );
  await wait(THROTTLE_MS);
}

// A nested path must reach the upstream's own handler rather than being
// dropped at the edge. Compare the shell's status with the upstream's for the
// same path: several of these apps legitimately 404 on unknown routes, so
// "not 404" would report a healthy rewrite as broken. The redirect source is
// the bare path only, so this checks the rewrite, not a redirect.
const DEEP_PATH = '/some/deep/path';
for (const route of manifest.routes) {
  const path = `${route.path}${DEEP_PATH}`;
  const upstreamDeep = `${route.upstream}${route.basePath ?? ''}${DEEP_PATH}`;
  // Both sides use probe() so transport errors retry symmetrically. Two zeros
  // must never count as a match: that would call a dead deployment healthy.
  const [shellRes, upstreamRes] = await Promise.all([probe(`${origin}${path}`), probe(upstreamDeep)]);
  check(
    path,
    shellRes.status !== 0 && shellRes.status === upstreamRes.status,
    `expected the upstream's ${upstreamRes.status}, got ${shellRes.status}${shellRes.error ? ` (${shellRes.error})` : ''} (the rewrite may not carry :path* through)`,
    'rewrite',
  );
  await wait(THROTTLE_MS);
}

// Every upstream must answer before the shell is considered healthy. A stale
// hostname here is the failure that matters most: the shell config stays
// internally consistent, every local test passes, and users still get a 404.
console.log('\nUpstreams\n');
const upstreamFailures = { transport: 0, redirect: 0, server: 0, missing: 0 };
for (const route of manifest.routes) {
  const res = await probe(`${route.upstream}/`);
  const flag = route.status === 'unverified' ? ' (unverified)' : '';
  const ok = res.status === 200;
  check(
    `${route.id}${flag}`,
    ok,
    `expected 200 from ${route.upstream}, got ${res.status}${res.error ? ` (${res.error})` : ''}`,
    'upstream',
  );
  if (!ok) {
    if (res.status === 0) upstreamFailures.transport += 1;
    else if (res.status >= 300 && res.status < 400) upstreamFailures.redirect += 1;
    else if (res.status >= 500) upstreamFailures.server += 1;
    else upstreamFailures.missing += 1;
  }
  await wait(THROTTLE_MS);
}

console.log(`\n${checked} checks, ${failures.length} failed`);
if (failures.length) {
  console.error(`\nFailed: ${failures.map((f) => f.label).join(', ')}`);
  const countIn = (group) => failures.filter((f) => f.group === group).length;

  if (countIn('app') === routes.length) {
    console.error(
      'Every app path failed while the root answered: the deployment is stale or the project ' +
        'is not linked to this repository, so the rewrites are not in effect.',
    );
  }
  if (countIn('redirect') > 0) {
    console.error('A bare path did not redirect to its trailing-slash form; check the redirects in vercel.json.');
  }
  if (countIn('rewrite') > 0) {
    console.error('A nested path differs from its upstream; check the :path* rewrite in vercel.json.');
  }
  if (upstreamFailures.transport > 0) {
    console.error('An upstream could not be reached after retry; check the network or a cold start before editing routes.');
  }
  if (upstreamFailures.redirect > 0) {
    console.error('An upstream redirects instead of serving 200; follow it and confirm it still serves this app.');
  }
  if (upstreamFailures.server > 0) {
    console.error('An upstream returned a server error; check that its own deployment is healthy.');
  }
  if (upstreamFailures.missing > 0) {
    console.error(
      'An upstream 404 means the hostname in routes.json no longer exists. Vercel project ' +
        'URLs change when a project is renamed or redeployed; update routes.json and vercel.json.',
    );
  }
  process.exitCode = 1;
} else {
  console.log('Deployment matches routes.json.');
}
