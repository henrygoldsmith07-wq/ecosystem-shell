# Ecosystem Shell

The shell gives the first-party apps one browser origin so Pulse can read the
explicitly published, consent-gated histories they already own. It is a static
`index.html` plus Vercel rewrites; it owns no user data.

## Routing table

| Path | App | Prefix | Shared history |
|------|-----|--------|----------------|
| `/pulse` | apps/pulse | stripped | Pulse store |
| `/arise` | apps/arise | stripped | `arise.store.v1` |
| `/french` | apps/french-practice | stripped | `fp.pulse-history.v2` (+ `fp.pulse-opt-in`) |
| `/forq` | apps/food-shopping-os | preserved | `forq-state-v2` (+ `forq-pulse-opt-in`) |
| `/reflect` | apps/emotion-tracker | preserved | `reflectEntries` |
| `/revise` | apps/revise | preserved | authenticated cloud history |
| `/rapport` | apps/rapport | preserved | `rapport.pulse-history.v2` |

`/x` redirects to `/x/`, then `/x/` and `/x/:path*` are rewritten upstream.
The Vite apps use stripped prefixes because their assets are relative. Next
apps use a matching `APP_BASE_PATH` so their generated assets and API routes
retain the prefix.

That is also why a bare `/x` rewrite exists only for the preserved apps
(`/forq`, `/reflect`, `/revise`, `/rapport`): their `APP_BASE_PATH` means the
upstream must be reached at `/forq`, not at its root. The stripped apps are
reached only after the redirect turns `/x` into `/x/`, which rewrites to the
upstream root. Adding a bare rewrite to a stripped app would serve it at a path
its relative assets do not expect. `vercel.json` is JSON and cannot carry
comments, and the Vercel schema rejects unknown top-level keys, so this note
lives here; `tests/routing.test.mjs` asserts the asymmetry so it cannot be
"fixed" by accident.

## Release and rollback

Set `APP_BASE_PATH` to `/forq`, `/reflect`, `/revise` or `/rapport` on the
corresponding upstream deployment before promoting the shell route. Unsetting
the variable and restoring the previous shell route is the rollback path. The
route manifest in `routes.json` and the Vercel config both declare the routing
table, and `npm test` asserts they agree, so a drifted route fails CI rather
than reaching production.

Run the checks with `npm test`. There is no install step: the tests use only the
Node standard library. CI runs them on every push to `main`.

The shell ships only `index.html` and `vercel.json`; `.vercelignore` allowlists
those two, so no repository material is uploaded or served.

### Checking a live deployment

`npm test` proves the routing table is internally consistent. It cannot prove
the deployment matches it, because the rewrites are applied by Vercel at the
edge. A stale or unlinked deployment serves the right `index.html` while every
app path 404s, which no local test can see.

`npm run test:deploy` checks a deployed origin against `routes.json`: the
landing page must return 200, every bare path must redirect to its trailing
slash, and every trailing-slash path must be served. Pass an origin to check a
preview rather than production:

```
node tests/deploy-smoke.mjs https://ecosystem-shell-abc123.vercel.app
```

It exits non-zero on failure, so it works as a release gate.

**Current state: production is failing this check.** As of the last run,
`https://ecosystem-shell.vercel.app/` returns 200 and all seven redirects are
correct, but `/pulse/`, `/arise/`, `/french/`, `/forq/`, `/reflect/`, `/revise/`
and `/rapport/` all return 404 with `X-Vercel-Error: DEPLOYMENT_NOT_FOUND`.
The served `index.html` is byte-identical to the pre-repair commit, so the
deployed build predates the current source. Confirm the Vercel project is
linked to this repository and redeploy before relying on the shell.

### The two routing tables must match

`routes.json` is the human-readable manifest and `vercel.json` is what Vercel
actually executes. They are separate files, so they can drift. Adding or
retargeting a route means editing **both**, and `tests/routing.test.mjs` is what
catches it if you forget:

- every manifest path has a matching wildcard rewrite to the same upstream;
- every path redirects to its trailing-slash form;
- stripped routes have no bare rewrite, preserved routes do, and `basePath`
  always equals the route path;
- `index.html` links exactly the routes in the manifest;
- no two route paths nest, so the winner never depends on rule order.

A route whose upstream moves is a one-line change in two files, and the test
names the route that disagrees.

Forq is now routed and its known release blockers are closed: the generated
stylesheet uses relative type sizing and the price-alert flow has its expected
accessible label. Pulse reads Forq's existing `forq-state-v2` state once both
deployments share the origin.

## Architecture decisions

- [ADR 0001: Application routing is deterministic; no classifier.dev integration](docs/adr/0001-routing-is-deterministic-no-classifier.md)

## Data coverage

- Revise exposes an authenticated, transcript-free cloud history endpoint;
  Pulse still requires its own connector grant.
- Rapport mirrors its durable IndexedDB event log into a compact,
  transcript-free shared-origin envelope.
- French Practice retains full sessions and writes durable per-review events;
  the Pulse envelope is versioned separately from the heatmap aggregate.
- Revise's old `lastPullAt`, `onboardedAt` and `seedVersion` metadata keys are
  migrated once to `revise.*.v1` names. That migration is asserted in the
  Revise app repository, not here: this repository no longer contains the Revise
  source that performs it. What this repository enforces is the naming rule
  itself — durable shared-origin keys must carry an app prefix and a version
  suffix — applied to the keys listed in `tests/storage-collision.test.mjs`.
  `reflectEntries` is a known pre-convention key and is exempted there until
  Reflect migrates it; renaming it without a read-and-migrate step in that app
  would discard the user's existing history.
