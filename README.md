# Ecosystem Shell

The shell gives the first-party apps one browser origin so Pulse can read the
explicitly published, consent-gated histories they already own. It is a static
`index.html` plus Vercel rewrites; it owns no user data. The landing page names
the one shared key each app publishes, so the consent choice is visible before
you open it.

## Routing table

| Path | App | Prefix | Shared history |
|------|-----|--------|----------------|
| `/pulse` | apps/pulse | stripped | Pulse store |
| `/arise` | apps/arise | stripped | `arise.store.v1` |
| `/french` | apps/french-practice | stripped | `fp.pulse-history.v2` (+ `fp.pulse-opt-in`) |
| `/forq` | apps/food-shopping-os | stripped | `forq-state-v2` (+ `forq-pulse-opt-in`) |
| `/reflect` | apps/emotion-tracker | stripped | `reflectEntries` |
| `/revise` | apps/revise | stripped | authenticated cloud history |
| `/rapport` | apps/rapport | stripped | `rapport.pulse-history.v2` |

`/x` redirects to `/x/`, then `/x/` and `/x/:path*` are rewritten upstream. Every
route is now **stripped**: each app is served from its own Vercel root, so the
upstream is reached at `/` and the shell path is not part of the upstream's
asset or API paths. The App column names the source repository; the manifest's
`app` field is a free-form display label and is not used for routing.

### Upstream hostnames are the fragile part

Each app is its own Vercel project, and the `*.vercel.app` hostname changes if a
project is renamed, recreated, or redeployed under a new name. When that
happens the shell does not error: `routes.json` and `vercel.json` stay
internally consistent, every local test passes, and users get a 404 from the
edge. Nothing in the repository notices.

That is why `npm run test:deploy` probes each upstream in `routes.json` directly
and not just the shell's own paths. Treat an upstream 404 as a routing bug to
fix, and update **both** `routes.json` and `vercel.json` when a hostname moves.

**Reflect and Rapport are currently unreachable.** Their hostnames in
`routes.json` return 404. Both repos are private and publish no `homepage`, so
the source alone does not give a usable URL. Both are marked `"status":
"unverified"` in the manifest, which the smoke test surfaces rather than hiding.
The landing page shows these two as non-interactive cards rather than links, so
nobody has to follow a known 404. When a hostname is restored, turn its card
back into a link and remove the marker.

The obvious public names are traps (checked 2026-11-16): `reflect.vercel.app` is
an unrelated URL shortener (its own description says so) and
`rapport.vercel.app` returns 451. Neither hosts these apps. Reflect is deployed,
but not publicly proxyable: the latest Vercel production deployment recorded on
the private `emotion-tracker` repo
(`emotion-tracker-cq25efcjp-henry-107b.vercel.app`) redirects to a Vercel login
page, and a shell upstream must work for signed-out users. That URL is a
rejected retarget candidate, not the configured upstream; the dead host still
configured in `routes.json` is `reflect-site-henrygoldsmith07-9188s-projects.vercel.app`. Rapport has no
production deployment recorded: its recent previews were blocked or completed
as preview-only, and every probed URL redirects to the same Vercel login page.
Do not retarget a route without confirming the app's identity and public
reachability on that origin.

**Deployment status (re-verified 2026-11-17).** The shell serves the current build:
five app paths now serve 200 and their bare paths redirect correctly. Only
Reflect and Rapport still 404, matching their dead upstreams above. If every app
path 404s again, the deployment is stale or the project is unlinked — confirm
the Vercel project is connected to this repository and redeploy.

## Release and rollback

No upstream environment variable needs to be set now that every route is
stripped. Promoting a shell route is a change to `routes.json` and
`vercel.json`; the rollback path is to restore the previous pair of values.

The route manifest in `routes.json` and the Vercel config both declare the
routing table, and `npm test` asserts they agree, so a drifted route fails
rather than reaching production. `npm run test:deploy` then confirms each
upstream still answers, which is the failure a local test structurally cannot
see.

Run the checks with `npm test`. There is no install step: the tests use only the
Node standard library, so they run fully offline. GitHub Actions runs the same
suite on every push and pull request to `main`, but run it locally before
changing a route. CI stays offline on purpose: `npm run test:deploy` needs the
live site and is a release gate, not a push check.

The shell ships only its two HTML pages (`index.html` and `404.html`) and
`vercel.json`; `.vercelignore` allowlists those, so no repository material is
uploaded or served.

The shell pages also send `Content-Security-Policy: frame-ancestors 'none'` and
`X-Frame-Options: DENY` from `vercel.json` on `/`, `/index.html` and
`/404.html`. The inline CSP cannot carry `frame-ancestors` (browsers ignore it
in a `<meta>` tag), and a global header would also apply to the rewritten apps,
so the framing rules are scoped to the shell's own pages.

### Browser baseline

The shell targets current evergreen browsers. It loads no web fonts, no
JavaScript and no external assets (the CSP blocks them), and the newer CSS it
uses degrades gracefully in older engines: `text-wrap: balance` and
`overflow-x: clip` are ignored without breaking layout, and `:focus-visible`
falls back to the browser default focus ring. `prefers-reduced-motion`
shortens the 0.15 s card hover transition; the pages have no other animation.

### Checking a live deployment

`npm test` proves the routing table is internally consistent. It cannot prove
the deployment matches it, because the rewrites are applied by Vercel at the
edge. A stale or unlinked deployment serves the right `index.html` while every
app path 404s, which no local test can see.

`npm run test:deploy` checks a deployed origin against `routes.json`: the
landing page must return 200, every bare path must redirect to its trailing
slash, and every trailing-slash path must be served. It also fetches the custom
404 page and compares each nested path against it: an edge-level 404 returning
that exact body now fails the rewrite check, even when the upstream also 404s.
Pass an origin to check a preview rather than production:

```
node tests/deploy-smoke.mjs https://ecosystem-shell-abc123.vercel.app
```

It exits non-zero only on a new failure, so it works as a release gate. A
transient rate-limit or server error is retried once before it fails; a 404 is
never retried, so a dead hostname still fails promptly. It also checks that the
landing page and 404 page send the framing-protection headers. An upstream that answers
401, 403 or 451 is reported as blocked rather than missing: the host is
reachable but refuses signed-out requests (for example Vercel Deployment
Protection), so confirm its identity instead of retargeting the route. It also
probes each upstream, and marks any route carrying `"status": "unverified"` in
`routes.json` so an unknown hostname is visible rather than silent: those checks
print `KNOWN`, appear in the closing summary, and never turn the gate red on
their own. The two dead routes below are reported this way.

### The two routing tables must match

`routes.json` is the human-readable manifest and `vercel.json` is what Vercel
actually executes. They are separate files, so they can drift. Adding or
retargeting a route means editing **both**, and `tests/routing.test.mjs` is what
catches it if you forget:

- every manifest path has matching bare and wildcard rewrites to the same
  upstream;
- every path redirects to its trailing-slash form;
- stripped routes have no bare rewrite, preserved routes do, and `basePath`
  always equals the route path;
- `index.html` links exactly the routes in the manifest, and the README table
  lists the same set;
- no two route paths nest, so the winner never depends on rule order.

Adding a route needs one more step: `tests/storage-collision.test.mjs` requires
every route to have a shared-origin key or a stated exemption. Retargeting an
existing route does not.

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
