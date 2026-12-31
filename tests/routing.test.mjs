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

// JSON.parse keeps the last value of a repeated key, so a duplicate is
// invisible after parsing. Scan the raw text so a repeat at any depth is
// caught: a second "source" inside one rewrite object would silently drop the
// routing it describes.
function duplicateKeys(text) {
  const dupes = [];
  const stack = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const own = stack[stack.length - 1];
      if (own?.type === 'object' && own.expectKey) {
        const key = text.slice(i + 1, j);
        if (own.keys.has(key)) dupes.push(key);
        own.keys.add(key);
        own.expectKey = false;
      }
      i = j + 1;
      continue;
    }
    if (ch === '{') stack.push({ type: 'object', keys: new Set(), expectKey: true });
    else if (ch === '[') stack.push({ type: 'array' });
    else if (ch === '}' || ch === ']') stack.pop();
    else if (ch === ',' && stack[stack.length - 1]?.type === 'object') stack[stack.length - 1].expectKey = true;
    i += 1;
  }
  return dupes;
}

test('vercel.json has no duplicate keys at any nesting depth', () => {
  // A duplicated key silently keeps the last value, which once turned a
  // "rewrites" array into a second "redirects" and dropped every rewrite.
  const dupes = duplicateKeys(vercelText);
  assert.deepEqual(dupes, [], `duplicate key(s) in vercel.json: ${[...new Set(dupes)].join(', ')}`);
  assert.deepEqual(
    duplicateKeys('{"a":{"b":1,"b":2},"c":[{"d":1,"d":2}]}'),
    ['b', 'd'],
    'the scan must see duplicate keys inside nested objects and arrays',
  );
});

test('vercel.json uses each route source only once', () => {
  for (const section of ['rewrites', 'redirects']) {
    const sources = (vercel[section] ?? []).map((rule) => rule.source);
    const dupes = sources.filter((s, i) => sources.indexOf(s) !== i);
    assert.deepEqual(
      [...new Set(dupes)],
      [],
      `duplicate source in vercel.${section}: ${[...new Set(dupes)].join(', ')}`,
    );
  }
});
test('vercel.json keeps its $schema so editors can validate it', () => {
  assert.equal(vercel.$schema, 'https://openapi.vercel.sh/vercel.json');
});

test('vercel.json sets baseline security headers on every path', () => {
  const global = vercel.headers?.find((rule) => rule.source === '/(.*)');
  assert.ok(global, 'vercel.json has no global header rule');
  const headers = new Map(global.headers.map((h) => [h.key.toLowerCase(), h.value]));
  assert.equal(
    headers.get('x-content-type-options'),
    'nosniff',
    'the shell and its upstreams should not be MIME-sniffed',
  );
  assert.equal(
    headers.has('referrer-policy'),
    false,
    'referrer policy belongs in the HTML pages; a global header would affect rewritten apps',
  );
});

test('shell pages deny framing via HTTP headers without affecting rewritten apps', () => {
  const bySource = new Map((vercel.headers ?? []).map((rule) => [rule.source, rule]));
  for (const source of ['/', '/index.html', '/404.html']) {
    const rule = bySource.get(source);
    assert.ok(rule, `vercel.json has no header rule for ${source}`);
    const headers = new Map(rule.headers.map((h) => [h.key.toLowerCase(), h.value]));
    assert.equal(
      headers.get('content-security-policy'),
      "frame-ancestors 'none'",
      `${source} must deny framing with CSP frame-ancestors; a meta tag cannot carry it`,
    );
    assert.equal(
      headers.get('x-frame-options'),
      'DENY',
      `${source} must deny framing for browsers that predate frame-ancestors`,
    );
  }
  const global = bySource.get('/(.*)');
  const globalHeaders = new Map((global?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]));
  assert.equal(globalHeaders.has('x-frame-options'), false, 'a global X-Frame-Options would affect rewritten apps');
  assert.equal(globalHeaders.has('content-security-policy'), false, 'a global CSP would affect rewritten apps');
});

test('CI pins actions, avoids persisted credentials and tests Node 20 plus 24', async () => {
  const workflow = await readFile(join(root, '.github/workflows/test.yml'), 'utf8');
  assert.doesNotMatch(
    workflow,
    /uses:\s*actions\/[^@\s]+@v\d+/u,
    'workflow actions must be pinned to an immutable commit SHA',
  );
  assert.match(workflow, /persist-credentials:\s*false/u, 'checkout must not persist the token');
  assert.match(
    workflow,
    /matrix:\s*\n\s*node-version:\s*\[20,\s*24\]/u,
    'CI must define a strategy matrix for Node 20 and 24',
  );
  assert.match(
    workflow,
    /node-version:\s*\$\{\{\s*matrix\.node-version\s*\}\}/u,
    'setup-node must consume the matrix value',
  );
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(pkg.engines.node, '>=20.6.0', 'CI should test the minimum supported Node and the current LTS');
});

test('both pages declare CSP and referrer policy without scripts', async () => {
  for (const file of ['index.html', '404.html']) {
    const html = await readFile(join(root, file), 'utf8');
    assert.match(
      html,
      /<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"/u,
      `${file} needs a restrictive inline CSP`,
    );
    assert.match(
      html,
      /<meta name="referrer" content="strict-origin-when-cross-origin"/u,
      `${file} needs a referrer policy`,
    );
    assert.doesNotMatch(html, /<script/u, `${file} must not ship a script`);
  }
});

test('routes.json is well-formed: unique ids and paths, https origins, known modes and statuses', () => {
  const ids = manifest.routes.map((r) => r.id);
  const paths = manifest.routes.map((r) => r.path);
  assert.ok(manifest.routes.length > 0, 'routes.json declares no routes');
  assert.equal(new Set(ids).size, ids.length, 'routes.json has duplicate route ids');
  assert.equal(new Set(paths).size, paths.length, 'routes.json has duplicate route paths');

  const PREFIX_MODES = new Set(['stripped', 'preserved']);
  const STATUSES = new Set(['unverified']);
  // Verified 2026-11-16: these public names are not these apps, so a retarget
  // here would replace one broken route with the wrong product.
  const KNOWN_WRONG = new Set(['https://reflect.vercel.app', 'https://rapport.vercel.app']);
  for (const route of manifest.routes) {
    assert.ok(
      !KNOWN_WRONG.has(route.upstream),
      `${route.id} points at a public hostname that is not this app`,
    );
    assert.match(route.id, /^[a-z][a-z0-9-]*$/u, `${route.id} is not a valid route id`);
    assert.match(
      route.path,
      /^\/[a-z][a-z0-9-]*$/u,
      `${route.path} is not a single-segment path`,
    );
    assert.match(
      route.upstream,
      /^https:\/\/[a-z0-9.-]+$/u,
      `${route.id} upstream must be an https origin with no path`,
    );
    assert.ok(
      PREFIX_MODES.has(route.prefixMode),
      `${route.id} has unknown prefixMode ${route.prefixMode}`,
    );
    if (route.status !== undefined) {
      assert.ok(STATUSES.has(route.status), `${route.id} has unknown status ${route.status}`);
    }
  }
});

const host = (destination) => /^https:\/\/([^/]+)/u.exec(destination)?.[1];
const sources = (rules) => new Set(rules.map((r) => r.source));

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

test('every manifest path is redirected to exactly its trailing-slash form', () => {
  const redirects = new Map(vercel.redirects.map((r) => [r.source, r]));
  for (const route of manifest.routes) {
    const redirect = redirects.get(route.path);
    assert.ok(
      redirect,
      `${route.path} does not redirect to ${route.path}/; assets resolve relative and would 404`,
    );
    assert.equal(
      redirect.destination,
      `${route.path}/`,
      `${route.path} redirects to ${redirect.destination}, not ${route.path}/`,
    );
    assert.equal(
      redirect.permanent,
      false,
      `${route.path} redirect must be temporary so a route can be retargeted`,
    );
  }
});

test('each route covers its bare, slash and wildcard forms consistently', () => {
  const rewrites = sources(vercel.rewrites);
  const bySource = new Map(vercel.rewrites.map((r) => [r.source, r.destination]));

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
    const upstream = route.upstream.replace(/\/$/u, '');
    const expectedBare =
      route.prefixMode === 'preserved' ? `${upstream}${route.path}/` : `${upstream}/`;
    assert.equal(
      bySource.get(`${path}/`),
      expectedBare,
      `${route.id} bare rewrite does not point at the same upstream as the manifest`,
    );
  }
});

test('vercel.json declares no redirect or rewrite sources beyond the manifest', () => {
  const expectedRedirects = new Set(manifest.routes.map((r) => r.path));
  const expectedRewrites = new Set();
  for (const route of manifest.routes) {
    expectedRewrites.add(`${route.path}/`);
    expectedRewrites.add(`${route.path}/:path*`);
    if (route.prefixMode === 'preserved') expectedRewrites.add(route.path);
  }

  const redirectSources = vercel.redirects.map((r) => r.source);
  const rewriteSources = vercel.rewrites.map((r) => r.source);
  assert.equal(
    redirectSources.length,
    new Set(redirectSources).size,
    'vercel.json has a duplicate redirect source',
  );
  assert.equal(
    rewriteSources.length,
    new Set(rewriteSources).size,
    'vercel.json has a duplicate rewrite source',
  );
  assert.deepEqual(
    [...redirectSources].sort(),
    [...expectedRedirects].sort(),
    'redirect sources do not match the manifest (stray or missing route)',
  );
  assert.deepEqual(
    [...rewriteSources].sort(),
    [...expectedRewrites].sort(),
    'rewrite sources do not match the manifest (stray or missing route)',
  );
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

test('index.html links exactly the reachable routes in the manifest', () => {
  const linked = [...indexHtml.matchAll(/href="(\/[a-z-]+)\/"/gu)].map((m) => m[1]);
  const reachable = manifest.routes.filter((r) => r.status !== 'unverified').map((r) => r.path);

  assert.deepEqual(
    [...linked].sort(),
    [...reachable].sort(),
    'the landing page must link exactly the routes whose upstream is verified',
  );
  assert.equal(new Set(linked).size, linked.length, 'index.html links a path twice');
});

test('README routing table lists exactly the manifest paths', async () => {
  const readme = await readFile(join(root, 'README.md'), 'utf8');
  const listed = [...readme.matchAll(/^\|\s*`(\/[a-z-]+)`\s*\|/gmu)].map((m) => m[1]);
  assert.deepEqual(
    listed.sort(),
    manifest.routes.map((r) => r.path).sort(),
    'the README routing table and routes.json disagree about which apps are routed',
  );
});

test('index.html declares its language, one main heading and a title', () => {
  assert.match(indexHtml, /<html lang="[a-z-]+">/u, 'the page must declare a language');
  assert.equal(
    (indexHtml.match(/<h1\b/gu) ?? []).length,
    1,
    'the page must have exactly one main heading',
  );
  assert.match(indexHtml, /<title>[^<]+<\/title>/u, 'the page must have a title');
});

test('every app card has a text label and links keep a visible focus indicator', () => {
  const cards = [...indexHtml.matchAll(/<(?:a|div) class="app"[^>]*>([\s\S]*?)<\/(?:a|div)>/gu)];
  assert.equal(cards.length, manifest.routes.length, 'the page must have one labelled card per route');
  for (const [, body] of cards) {
    const label = /<strong>([^<]+)<\/strong>/u.exec(body)?.[1]?.trim();
    assert.ok(label, `an app card has no text label: ${body.slice(0, 80)}`);
  }
  assert.match(
    indexHtml,
    /a\.app:focus-visible\s*\{[^}]*\boutline\s*:/u,
    'app links need an explicit focus outline for keyboard users',
  );
  assert.match(
    indexHtml,
    /<ul role="list">/u,
    'the app list needs an explicit role so Safari VoiceOver keeps list semantics',
  );
});

test('404.html offers a way back to the app list', async () => {
  const notFound = await readFile(join(root, '404.html'), 'utf8');
  assert.match(notFound, /<html lang="[a-z-]+">/u, 'the 404 page must declare a language');
  assert.equal((notFound.match(/<h1\b/gu) ?? []).length, 1, 'the 404 page must have one main heading');
  assert.match(notFound, /<a class="app" href="\/">/u, 'the 404 page must link back to the landing page');
});

test('the 404 card keeps its route label in the first column', async () => {
  const notFound = await readFile(join(root, '404.html'), 'utf8');
  assert.doesNotMatch(
    notFound,
    /a\.app\s+span\s*\{/u,
    'a generic a.app span rule also matches .route and overrides its grid-column',
  );
});

test('both pages scale with user font size and keep card borders visible', async () => {
  const lum = (hex) => {
    const channels = [1, 3, 5].map((i) => {
      const value = parseInt(hex.slice(i, i + 2), 16) / 255;
      return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  };
  const ratio = (a, b) => {
    const [high, low] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (high + 0.05) / (low + 0.05);
  };

  for (const file of ['index.html', '404.html']) {
    const html = await readFile(join(root, file), 'utf8');
    assert.doesNotMatch(html, /font:\s*\d+px/u, `${file} must not pin body text to pixels`);
    assert.match(html, /font:\s*1rem\/1\.55/u, `${file} body text must scale with the user's font size`);

    const [light, dark] = html.split('@media (prefers-color-scheme: dark)');
    for (const [theme, block] of [['light', light], ['dark', dark]]) {
      const tokens = Object.fromEntries(
        [...block.matchAll(/--([a-z]+):\s*(#[0-9a-f]{6})/gu)].map((m) => [m[1], m[2]]),
      );
      // A card border is adjacent to the card fill, the page background and
      // the pressed (soft) fill, so it must clear 3:1 against all three.
      for (const surface of ['card', 'bg', 'soft']) {
        const contrast = ratio(tokens.line, tokens[surface]);
        assert.ok(
          contrast >= 3,
          `${file} ${theme} border is ${contrast.toFixed(3)}:1 against --${surface}, below 3:1`,
        );
      }
      // Text tokens keep WCAG AA 4.5:1 on every surface they sit on.
      for (const [text, surfaces] of [
        ['fg', ['bg', 'card', 'soft']],
        ['muted', ['bg', 'card']],
        ['accent', ['bg']],
      ]) {
        for (const surface of surfaces) {
          const contrast = ratio(tokens[text], tokens[surface]);
          assert.ok(
            contrast >= 4.5,
            `${file} ${theme} --${text} text is ${contrast.toFixed(2)}:1 on --${surface}, below 4.5:1`,
          );
        }
      }
    }
  }
});

test('both pages declare light and dark theme colours', async () => {
  for (const file of ['index.html', '404.html']) {
    const html = await readFile(join(root, file), 'utf8');
    assert.match(
      html,
      /name="theme-color" content="#ffffff" media="\(prefers-color-scheme: light\)"/u,
      `${file} needs a light theme colour`,
    );
    assert.match(
      html,
      /name="theme-color" content="#14161a" media="\(prefers-color-scheme: dark\)"/u,
      `${file} needs a dark theme colour`,
    );
  }
});

test('unavailability markers match the unverified routes', () => {
  const marked = [
    ...indexHtml.matchAll(/<div class="app" data-route="(\/[a-z-]+)\/" data-unavailable="true"/gu),
  ]
    .map(([, path]) => path)
    .sort();
  const unverified = manifest.routes
    .filter((r) => r.status === 'unverified')
    .map((r) => r.path)
    .sort();
  assert.deepEqual(
    marked,
    unverified,
    'the landing page must mark exactly the routes whose upstream is unverified',
  );
  assert.doesNotMatch(
    indexHtml,
    /aria-disabled/u,
    'a plain card cannot expose a disabled state; the badge text conveys unavailability',
  );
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

test('.vercelignore allowlists only the files the shell serves', async () => {
  const text = await readFile(join(root, '.vercelignore'), 'utf8');
  const rules = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  assert.equal(rules[0], '/*', 'the allowlist must ignore everything before re-including shell files');
  const included = rules
    .filter((rule) => rule.startsWith('!'))
    .map((rule) => rule.slice(1))
    .sort();
  assert.deepEqual(
    included,
    ['404.html', 'index.html', 'vercel.json'],
    'only the two shell pages and vercel.json may be uploaded',
  );
});

test('the register is grouped into labelled sections without losing a card', () => {
  const sections = [...indexHtml.matchAll(/<section aria-labelledby="([^"]+)">/gu)].map(([, id]) => id);
  assert.equal(sections.length, 3, 'the landing page should group apps into three named sections');
  assert.equal(new Set(sections).size, sections.length, 'a section label is used twice');
  for (const id of sections) {
    assert.match(indexHtml, new RegExp(`<h2 id="${id}">[A-Za-z ]+</h2>`, 'u'), `section ${id} has no heading`);
  }
  const cards = [...indexHtml.matchAll(/<(?:a|div) class="app"[^>]*>/gu)];
  assert.equal(cards.length, manifest.routes.length, 'grouping dropped or duplicated an app card');
  for (const card of cards) {
    const group = indexHtml.slice(indexHtml.lastIndexOf('<section', indexHtml.indexOf(card[0])), indexHtml.indexOf(card[0]));
    assert.match(group, /aria-labelledby=/u, 'an app card sits outside a labelled section');
  }
});

test('the availability summary matches the manifest', () => {
  const verified = manifest.routes.filter((r) => r.status !== 'unverified').length;
  const expected = `${verified} of ${manifest.routes.length} apps`;
  assert.ok(
    indexHtml.includes(`<dd>${expected}</dd>`),
    `the page should show "${expected}" as available`,
  );
});

test('the hero count and its dots match the manifest', () => {
  const verified = manifest.routes.filter((r) => r.status !== 'unverified').length;
  const count = /<span class="count-n">(\d+)<\/span><span class="count-d">\/(\d+)<\/span>/u.exec(indexHtml);
  assert.ok(count, 'the hero needs the available/total numeral');
  assert.equal(Number(count[1]), verified, 'the hero numerator must equal the available apps');
  assert.equal(Number(count[2]), manifest.routes.length, 'the hero denominator must equal the route count');
  const dots = [...indexHtml.matchAll(/<li(?: class="on")?><\/li>/gu)].map((m) => m[0]);
  assert.equal(dots.length, manifest.routes.length, 'the dot strip needs one dot per route');
  assert.equal(
    dots.filter((dot) => dot.includes('on')).length,
    verified,
    'the lit dots must equal the available apps',
  );
});

test('in-page navigation reaches every group and the top', () => {
  const ids = [...indexHtml.matchAll(/<section aria-labelledby="([^"]+)">/gu)].map(([, id]) => id);
  for (const id of ids) {
    assert.ok(indexHtml.includes(`href="#${id}"`), `no jump link targets ${id}`);
  }
  assert.match(indexHtml, /<main id="top">/u, 'the page needs a top anchor');
  assert.match(indexHtml, /href="#top"/u, 'the page needs a back-to-top link');
});

test('the lede app count matches the manifest', () => {
  const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const lede = /<p class="lede">([^<]+)<\/p>/u.exec(indexHtml)?.[1] ?? '';
  assert.ok(lede.startsWith('Seven apps,'), 'the lede must open with "<Number> apps,"');
  const word = lede.split(' ')[0].toLowerCase();
  assert.equal(
    words.indexOf(word),
    manifest.routes.length,
    `the lede says "${word}" but routes.json has ${manifest.routes.length} routes`,
  );
});

test('every styled link family keeps an explicit focus-visible outline', async () => {
  const notFound = await readFile(join(root, '404.html'), 'utf8');
  const families = ['a.app', '.jump a', '.back a'];
  for (const [file, html] of [['index.html', indexHtml], ['404.html', notFound]]) {
    const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    let checked = 0;
    for (const family of families) {
      const used = style.includes(family + ' {') || style.includes(family + ':') || style.includes(family + ',');
      if (!used) continue;
      checked += 1;
      const i = style.indexOf(family + ':focus-visible');
      assert.ok(i >= 0, file + ': ' + family + ' needs a focus-visible rule');
      const block = style.slice(i, style.indexOf('}', i));
      assert.ok(block.includes('outline'), file + ': ' + family + ':focus-visible needs an outline');
    }
    assert.ok(checked > 0, file + ' has no styled links to check');
  }
});
