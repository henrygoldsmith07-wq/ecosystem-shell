export function redirectsToPath(location, expectedPath, origin) {
  if (!location) return false;

  try {
    const target = new URL(location, `${origin}/`);
    const expected = new URL(expectedPath, `${origin}/`);
    return target.origin === expected.origin && target.pathname === expected.pathname;
  } catch {
    return false;
  }
}
