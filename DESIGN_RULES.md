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
