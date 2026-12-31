# Design rules

The shell follows Henry's 10 UI unslop rules (24 Dec 2026), from @gkurttech's
"How to unslop your UI, part 1" — https://x.com/gkurttech/status/2136014514784989589.

1. **No colored left borders.** Use spacing, weight, a neutral border or a plain background instead.
2. **Delete extra text.** Cut every word that does not help the user act or understand.
3. **Never nest modals.** One layer: inline expansion, a popover, a separate page or a sheet.
4. **Write plain copy.** Short, concrete, human words; no jargon or marketing voice.
5. **Critique it, then delete more.** Remove anything that does not earn its place.
6. **Badges are for exceptions.** Normal states are plain text.
7. **No layout shift.** Reserve space for anything that loads.
8. **Make the full row clickable.** One target per row, with hover and focus states.
9. **Study real apps.** Copy proven patterns (Linear, Stripe, Notion, Vercel, Apple) instead of inventing a look.
10. **Use one skeleton.** One loading style across the app, matching the real content's layout.

## How the shell applies them

- The landing page is a register of full-row links: each available app is one
  `<a class="app">` target; unavailable apps are plain cards with a single
  "Unavailable right now." state line (the only exception state).
- Borders are neutral (`--line`); there are no coloured left bars, no modals,
  no scripts, no external assets and no loading skeletons.
- Copy is plain: descriptions say what each app does, and the shared-key labels
  name the one storage key each app publishes.
- The 404 page reuses the same card pattern and keeps the route label in the
  first column; do not add a generic `a.app span` rule that also matches
  `.route`.

## Design bar (29 Dec 2026)

The shell is also held to Henry's design bar (docs/ui-references.md), applied
in the 29 Dec design pass:

- **One strong visual anchor per screen.** The hero numeral — `5/7` on the
  landing page with a dot per app (lit = available), `404` on the not-found
  page. Everything else is quiet.
- **One accent colour per screen.** The green `--accent` (with its mint
  `--ink-accent` on the dark hero panel); no second hue.
- **Real materials and soft shadows.** Cards carry a layered shadow, an inset
  top edge, and lift 2px on hover; the hero is a rounded panel with a radial
  accent glow.
- **Big numerals.** `5/7` and `404` are the only oversized type; the count is
  generated from the manifest by the test suite, so it cannot drift.
- **One idea per screen.** The landing page is the availability count plus the
  list of apps; the 404 page is the missing address plus one way back.
- **Palette.** Cool grey-green paper `#edf0ec` in light and a green-tinted
  black `#0d1411` in dark — not beige. Dark keeps text at ~90% white, close
  surfaces lighter than the page, and a thin light top edge (dark-mode rules).
- **Type.** The system grotesk at 800/700 for display and 600 for names in
  dark (thinner text on dark), with a strong weight contrast against the body.
  CSP blocks every font file, so no web font is loaded.

## Miss-class checklist (software-factory rule, 31 Dec 2026)

Every change proves these before a PR; `npm test` is the single scripted check.

- CSS specificity capture — a generic selector overrides a classed rule. Guard: no generic `a.app span` rule; dots and route checks in `tests/routing.test.mjs`.
- Duplicate JSON keys at any depth in `vercel.json` — `JSON.parse` keeps the last value. Guard: `duplicateKeys()` scanner and unique rewrite/redirect sources.
- Counts and labels out of sync with `routes.json` — "Seven apps", the hero 5/7, the lit dots. Guard: lede count, hero count, per-dot `data-route` lit state in manifest order.
- Contrast tokens below WCAG AA on every adjacent surface — Guard: 3:1 borders against card/bg/soft and 4.5:1 text tokens.
- Dark mode parity — theme-color meta tags, dark palette tokens, thinner weights. Guard: theme-colour test.
- Framing headers — CSP `frame-ancestors 'none'` and `X-Frame-Options: DENY` on `/`, `/index.html`, `/404.html` only. Guard: routing test and deploy smoke.
- Unknown path serves 404 with the shell 404 body. Guard: deploy smoke (`npm run test:deploy`).
- Layout under extremes — long names, big numbers, many items. Guard: break-test at 320/390 px (24 dots stay 10 px, `scrollWidth` equals `innerWidth`).
- Focus-visible on every styled link family. Guard: routing test checks `a.app`, `.jump a`, `.back a`.
- Browser baseline and older-browser workarounds — audit each round; documented in README and DESIGN_RULES.
