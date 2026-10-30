export function redirectsToPath(location, expectedPath, origin) {
  if (!location || !expectedPath || !origin) return false;

  try {
    const base = new URL(origin);
    if (
      !['http:', 'https:'].includes(base.protocol) ||
      base.username ||
      base.password ||
      base.pathname !== '/' ||
      base.search ||
      base.hash
    ) return false;

    const target = new URL(location, base);
    const expected = new URL(expectedPath, base);
    return target.origin === base.origin && expected.origin === base.origin && target.pathname === expected.pathname;
  } catch {
    return false;
  }
}
