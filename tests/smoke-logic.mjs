// Pure helpers for the live smoke gate, kept separate so they can be tested
// offline. The fetch/CLI wrapper lives in deploy-smoke.mjs.

export function isRedirectTo(result, target, origin) {
  const location = result.location ?? '';
  return (
    result.status >= 300 &&
    result.status < 400 &&
    (location === target || location === `${origin}${target}`)
  );
}

export function deepPathOk(shellResult, upstreamResult) {
  // Two transport failures must not count as a healthy rewrite.
  return shellResult.status !== 0 && shellResult.status === upstreamResult.status;
}

export function classifyUpstream(result) {
  if (result.status === 0) return 'transport';
  if (result.status === 429) return 'throttled';
  if (result.status >= 300 && result.status < 400) return 'redirect';
  if (result.status >= 500) return 'server';
  if (result.status === 200) return 'ok';
  // The host answered but refuses signed-out requests: Vercel Deployment
  // Protection returns 401/403, and 451 is a legal block. That is not a
  // missing hostname, so it must not send the operator to retarget the route.
  if (result.status === 401 || result.status === 403 || result.status === 451) return 'blocked';
  return 'missing';
}

// A single 429 or 5xx is often a cold start or a rate-limit burst from the
// pooled requests, not a broken route. Retry those once before reporting them.
// A 404 is never retried: a dead hostname must still fail the gate promptly.
export function isRetryableStatus(status) {
  return status === 0 || status === 429 || status >= 500;
}

// An unmatched path on the shell serves the exact 404.html body. If a nested
// route returns that body, the edge 404ed and the :path* rewrite never reached
// the upstream, even when both sides returned 404. Compare against the live
// 404 page rather than a hardcoded string so a copy change cannot stale it.
export function isShellNotFound(result, notFoundText) {
  if (!notFoundText || typeof result.text !== 'string') return false;
  return result.text.trim() === notFoundText.trim();
}
