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
  if (result.status >= 300 && result.status < 400) return 'redirect';
  if (result.status >= 500) return 'server';
  if (result.status === 200) return 'ok';
  return 'missing';
}
