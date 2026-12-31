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
import { classifyUpstream, deepPathOk, isRedirectTo, isRetryableStatus, isShellNotFound } from './smoke-logic.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const DEFAULT_ORIGIN = 'https://ecosystem-shell.vercel.app';

const origin = (process.argv[2] ?? DEFAULT_ORIGIN).replace(/\/$/u, '');
const manifest = JSON.parse(await readFile(join(root, 'routes.json'), 'utf8'));
const routes = manifest.routes.map((r) => r.path);

// Count what was actually checked rather than recomputing it: the arithmetic
// drifted once already and silently under-reported the total.
let checked = 0;
const failures = [];
// Known-dead upstreams are surfaced, not hidden, but they must not keep the
// release gate permanently red: a red gate should mean a new regression.
const knownFailures = [];
// Keep the group so the closing guidance can name the actual cause instead of
// printing every possible diagnosis for every failure.
const check = (label, ok, detail, group, known = false) => {
  checked += 1;
  const mark = ok ? 'ok  ' : known ? 'KNOWN' : 'FAIL';
  console.log(`${mark} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) (known ? knownFailures : failures).push({ label, group });
};

const unverifiedPaths = new Set(
  manifest.routes.filter((r) => r.status === 'unverified').map((r) => r.path),
);

// Requests run in a small pool instead of a 400ms-spaced queue: the old gate
// spent roughly half its runtime doing nothing but waiting between calls.
// Three workers keep the burst small for Vercel's per-client rate limit.
const CONCURRENCY = 3;
// A hung upstream must fail the gate, not hang it forever.
const REQUEST_TIMEOUT_MS = 10_000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Bounded concurrency with results in input order, so a slow request cannot
// reorder the report and every failure is still attributed to its route.
async function mapPool(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await worker(items[i], i);
      }
    }),
  );
  return results;
}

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
      headers: res.headers,
      ...(withBody ? { text: await res.text() } : {}),
    };
  } catch (error) {
    return { status: 0, error: error.cause?.message ?? error.message };
  }
}

const statusOf = (path, withBody = false) => probe(`${origin}${path}`, withBody);

// The shell pages must refuse to be framed. A meta CSP cannot carry
// frame-ancestors, so this has to arrive as an HTTP header from vercel.json.
const hasFramingProtection = (res) =>
  res.headers?.get('x-frame-options') === 'DENY' &&
  (res.headers?.get('content-security-policy') ?? '').includes("frame-ancestors 'none'");

// Probe a URL for reachability, retrying once on a transient failure (transport
// error, rate limit or server error). A 404 is never retried: a dead hostname
// must still fail the gate promptly. Every check goes through probe so a single
// cold start or rate-limit burst cannot produce a false red gate.
async function probe(url, withBody = false) {
  let last;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    last = await fetchStatus(url, withBody);
    if (!isRetryableStatus(last.status)) return last;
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
check(
  'landing page framing protection',
  hasFramingProtection(rootRes),
  "expected X-Frame-Options: DENY and CSP frame-ancestors 'none'",
  'headers',
);

// Fetch the custom 404 page once. An unmatched path serves this exact body, so
// it is the marker that tells an edge-level 404 from an upstream's own 404.
const notFoundRes = await statusOf('/404.html', true);
check(
  '/404.html',
  notFoundRes.status === 200 && (notFoundRes.text ?? '').length > 0,
  'expected the shell 404 page, needed to detect rewrite failures',
  'content',
);
check(
  '/404.html framing protection',
  hasFramingProtection(notFoundRes),
  "expected X-Frame-Options: DENY and CSP frame-ancestors 'none'",
  'headers',
);

// An unknown path must answer 404 with the shell's own 404 page. Falling back
// to the landing page (or a generic edge 404) would hide broken links.
const unknownPath = '/no-such-route-404-check';
const unknownRes = await statusOf(unknownPath, true);
check(
  unknownPath,
  unknownRes.status === 404 && isShellNotFound(unknownRes, notFoundRes.text),
  `expected 404 with the shell 404 page, got ${unknownRes.status}${unknownRes.error ? ` (${unknownRes.error})` : ''}`,
  'notfound',
);

// The bare path must redirect to exactly its trailing-slash form. A loose
// "contains" check would accept a redirect to some other path that happens to
// include this one, so compare the whole location.
const redirectResults = await mapPool(routes, CONCURRENCY, async (path) => statusOf(path));
routes.forEach((path, i) => {
  const res = redirectResults[i];
  const target = `${path}/`;
  const location = res.location ?? '';
  check(`${path}`, isRedirectTo(res, target, origin), `expected a redirect to ${target}, got ${res.status}${location ? ` -> ${location}` : ''}`, 'redirect', unverifiedPaths.has(path));
});

// The trailing-slash form must be served by an upstream, not 404 at the edge.
const appResults = await mapPool(routes, CONCURRENCY, async (path) => statusOf(`${path}/`));
routes.forEach((path, i) => {
  const res = appResults[i];
  check(
    `${path}/`,
    res.status === 200,
    `expected 200, got ${res.status}${res.error ? ` (${res.error})` : ''}`,
    'app',
    unverifiedPaths.has(path),
  );
});

// A nested path must reach the upstream's own handler rather than being
// dropped at the edge. Compare the shell's status with the upstream's for the
// same path: several of these apps legitimately 404 on unknown routes, so
// "not 404" would report a healthy rewrite as broken. The redirect source is
// the bare path only, so this checks the rewrite, not a redirect.
const DEEP_PATH = '/some/deep/path';
const deepResults = await mapPool(manifest.routes, CONCURRENCY, async (route) => {
  const path = `${route.path}${DEEP_PATH}`;
  const upstreamDeep = `${route.upstream}${route.basePath ?? ''}${DEEP_PATH}`;
  // Both sides use probe() so transport errors retry symmetrically. Two zeros
  // must never count as a match: that would call a dead deployment healthy.
  const [shellRes, upstreamRes] = await Promise.all([
    probe(`${origin}${path}`, true),
    probe(upstreamDeep),
  ]);
  return { path, shellRes, upstreamRes, known: route.status === 'unverified' };
});
for (const { path, shellRes, upstreamRes, known } of deepResults) {
  // A matching status is still not enough when both are 404: if the shell
  // served its own 404 page, the edge dropped the path before the rewrite.
  const edgeNotFound = isShellNotFound(shellRes, notFoundRes.text);
  check(
    path,
    deepPathOk(shellRes, upstreamRes) && !edgeNotFound,
    edgeNotFound
      ? 'the edge served the shell 404 page; the :path* rewrite did not reach the upstream'
      : `expected the upstream's ${upstreamRes.status}, got ${shellRes.status}${shellRes.error ? ` (${shellRes.error})` : ''} (the rewrite may not carry :path* through)`,
    'rewrite',
    known,
  );
}

// Every upstream must answer before the shell is considered healthy. A stale
// hostname here is the failure that matters most: the shell config stays
// internally consistent, every local test passes, and users still get a 404.
console.log('\nUpstreams\n');
const upstreamFailures = { transport: 0, redirect: 0, server: 0, throttled: 0, blocked: 0, missing: 0 };
const upstreamResults = await mapPool(manifest.routes, CONCURRENCY, async (route) =>
  probe(`${route.upstream}/`),
);
manifest.routes.forEach((route, i) => {
  const res = upstreamResults[i];
  const flag = route.status === 'unverified' ? ' (unverified)' : '';
  const ok = res.status === 200;
  check(
    `${route.id}${flag}`,
    ok,
    `expected 200 from ${route.upstream}, got ${res.status}${res.error ? ` (${res.error})` : ''}`,
    'upstream',
    route.status === 'unverified',
  );
  if (!ok) upstreamFailures[classifyUpstream(res)] += 1;
});

console.log(`\n${checked} checks, ${failures.length} failed, ${knownFailures.length} known unverified`);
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
  if (countIn('headers') > 0) {
    console.error('A shell page is missing framing protection; check the headers rules in vercel.json and that the deployment is current.');
  }
  if (countIn('notfound') > 0) {
    console.error('An unknown path did not answer 404 with the shell 404 page; check that the deployment serves 404.html as its not-found document.');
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
  if (upstreamFailures.throttled > 0) {
    console.error('An upstream is rate-limiting these probes even after a retry; rerun the gate before editing routes.');
  }
  if (upstreamFailures.blocked > 0) {
    console.error(
      'An upstream refused signed-out requests (401/403/451). The host is reachable but not public: ' +
        'check Deployment Protection or access rules and confirm it still serves this app before retargeting.',
    );
  }
  if (upstreamFailures.missing > 0) {
    console.error(
      'An upstream 404/410 means the hostname in routes.json no longer exists. Vercel project ' +
        'URLs change when a project is renamed or redeployed; update routes.json and vercel.json.',
    );
  }
  process.exitCode = 1;
} else if (knownFailures.length) {
  console.log(`\nKnown unverified routes still unreachable: ${knownFailures.map((f) => f.label).join(', ')}.`);
  if (upstreamFailures.missing > 0) {
    console.log('Their hostnames in routes.json no longer resolve; retarget them in routes.json and vercel.json when a public upstream exists.');
  }
  if (upstreamFailures.blocked > 0) {
    console.log('Some unverified upstreams are reachable but refuse signed-out requests; confirm their identity before retargeting.');
  }
  console.log('No new failures: the release gate passes for every verified route.');
} else {
  console.log('Deployment matches routes.json.');
}
