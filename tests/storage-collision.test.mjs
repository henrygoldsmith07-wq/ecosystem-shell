import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// One level up from tests/ is this repository's root. The shell used to live at
// apps/ecosystem-shell/ inside the Ruflo monorepo, which needed a root three
// levels up plus a sibling apps/revise checkout. After the extraction the shell
// is the whole repo, so the root is one level up and nothing outside it exists.
// Note that new URL() resolves against the directory holding this file.
const root = fileURLToPath(new URL('../', import.meta.url));

// The durable, shared-origin storage keys this shell's apps publish, plus each
// app's separate consent key. Pulse reads the history key and only after the
// matching consent key is set, so both kinds matter and both must be unique.
//
// Entries are [appId, key, kind].
const KEYS = [
  ['forq', 'forq-state-v2', 'history'],
  ['forq-consent', 'forq-pulse-opt-in', 'consent'],
  ['french', 'fp.pulse-history.v2', 'history'],
  ['french-consent', 'fp.pulse-opt-in', 'consent'],
  ['rapport', 'rapport.pulse-history.v2', 'history'],
  ['reflect', 'reflectEntries', 'history'],
  ['reflect-consent', 'reflectPulseOptIn', 'consent'],
  ['arise', 'arise.store.v1', 'history'],
];

// Keys that predate the app-prefix-plus-version-suffix convention documented in
// the README. They are durable and must keep working, so they are exempted
// here rather than silently renamed. Migrating them is a separate change in the
// owning app repo: a rename without a read-and-migrate step loses the user's
// existing history.
const LEGACY_EXEMPT = new Set(['reflectEntries']);

// The convention itself: a namespaced key leads with its app's namespace and
// ends in a version suffix (".v2", "-v2", ".v3", ...). Asserting the rule rather
// than a hardcoded count means a new durable key is checked on sight.
const NAMESPACED = /^([a-z]+)[.-].*?[.-]v\d+$/u;

test('shared-origin history keys are unique and owned by one app', async () => {
  const keys = KEYS.map(([, key]) => key);
  assert.equal(
    new Set(keys).size,
    keys.length,
    'two apps publish the same storage key; Pulse would read the wrong history',
  );

  // No key may serve as both a history and a consent key for the same app.
  for (const [appId, key, kind] of KEYS) {
    const clashes = KEYS.filter(([, other, otherKind]) => other === key && otherKind !== kind);
    assert.deepEqual(
      clashes,
      [],
      `${key} (${appId}) is used as both history and consent storage`,
    );
  }
});

test('durable shared-origin keys carry an app prefix and a version suffix', () => {
  for (const [appId, key, kind] of KEYS) {
    if (kind !== 'history' || LEGACY_EXEMPT.has(key)) continue;
    assert.match(
      key,
      NAMESPACED,
      `${key} (${appId}) is durable and must be namespaced and versioned`,
    );
  }
});

// Routes that deliberately publish no shared-origin localStorage key, with the
// reason. These are not gaps in coverage; listing them keeps this test honest
// about which apps actually participate in the shared-origin contract.
const NO_SHARED_KEY = new Map([
  // Pulse is the consumer: it reads the other apps' keys, it publishes none.
  ['pulse', 'reads other apps; publishes no history key'],
  // Revise keeps its history in an authenticated cloud endpoint, not in
  // localStorage, so there is no key to collide with.
  ['revise', 'authenticated cloud history, not localStorage'],
]);

test('every route is accounted for: shared-origin key, or a stated exemption', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'routes.json'), 'utf8'));
  const publishers = new Set(KEYS.map(([appId]) => appId.replace(/-consent$/u, '')));

  for (const route of manifest.routes) {
    if (NO_SHARED_KEY.has(route.id)) {
      assert.equal(
        publishers.has(route.id),
        false,
        `${route.id} is exempted from the shared-origin key rule but now publishes a key; drop the exemption`,
      );
      continue;
    }
    assert.ok(
      publishers.has(route.id),
      `route ${route.id} is neither a shared-origin key publisher nor exempted; add its keys or an exemption reason`,
    );
  }

  // An exemption with no route left behind is stale and hides a real change.
  for (const id of NO_SHARED_KEY.keys()) {
    assert.ok(
      manifest.routes.some((r) => r.id === id),
      `exemption for ${id} no longer matches any route; remove it`,
    );
  }
});

test('every key publisher has a route or a stated exemption', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'routes.json'), 'utf8'));
  const routes = new Set(manifest.routes.map((r) => r.id));
  const publishers = new Set(KEYS.map(([appId]) => appId.replace(/-consent$/u, '')));
  for (const id of publishers) {
    assert.ok(
      routes.has(id) || NO_SHARED_KEY.has(id),
      `key publisher ${id} has no matching route or exemption; remove the stale key`,
    );
  }
});

test('the shell owns no user data: index.html ships no storage or network access', async () => {
  const html = await readFile(join(root, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /localStorage|sessionStorage|indexedDB/u, 'the shell must own no user data');
  assert.doesNotMatch(html, /<script/u, 'the shell must ship no script');
  assert.doesNotMatch(html, /\bfetch\s*\(|XMLHttpRequest/u, 'the shell must make no network request');
});

test('index.html loads no external assets', async () => {
  const html = await readFile(join(root, 'index.html'), 'utf8');
  assert.doesNotMatch(
    html,
    /<img\b|<iframe\b|<script\b[^>]*\bsrc=|<link\b[^>]*\brel="stylesheet"/u,
    'the shell must not load images, frames, scripts or stylesheets',
  );
  assert.doesNotMatch(
    html,
    /@import|url\(\s*["']?https?:/u,
    'the inline stylesheet must not fetch external assets',
  );
});

test('the 404 page is as private as the landing page', async () => {
  const html = await readFile(join(root, '404.html'), 'utf8');
  assert.doesNotMatch(
    html,
    /localStorage|sessionStorage|indexedDB|<script|\bfetch\s*\(|XMLHttpRequest/u,
    'the 404 page must own no data and run no script',
  );
  assert.doesNotMatch(
    html,
    /<img\b|<iframe\b|<link\b[^>]*\brel="stylesheet"/u,
    'the 404 page must load no external assets',
  );
});

test('index.html declares an inline favicon so no icon request is needed', async () => {
  const html = await readFile(join(root, 'index.html'), 'utf8');
  assert.match(
    html,
    /<link rel="icon" href="data:image\/svg\+xml,/u,
    'the shell should ship its icon inline instead of 404ing on /favicon.ico',
  );
});

// The landing page now carries the same transparency labels a privacy
// dashboard would: the one key Pulse reads, shown beside each app. Derive the
// expectation from KEYS so a renamed key cannot leave a stale label behind.
test('the landing page names each published shared key', async () => {
  const html = await readFile(join(root, 'index.html'), 'utf8');
  const historyKeys = KEYS.filter(([, , kind]) => kind === 'history').map(([, key]) => key);
  for (const key of historyKeys) {
    assert.ok(html.includes(`key: ${key}`), `index.html does not name ${key}`);
  }
  assert.equal(
    (html.match(/key: /gu) ?? []).length,
    historyKeys.length,
    'the landing page has a stale or duplicate key label',
  );
  assert.match(html, /publishes no key/u, 'Pulse should say it publishes no key');
  assert.match(html, /no local key/u, 'Revise should say it has no local key');
});

