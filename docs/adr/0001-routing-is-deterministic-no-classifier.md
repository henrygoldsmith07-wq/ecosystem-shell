# ADR 0001: Application routing is deterministic; no classifier.dev integration

- Status: Accepted
- Date: 2026-09-19
- Deciders: Platform architecture

## Context

The ecosystem shell gives the first-party Ruflo apps one browser origin so Pulse
can read the explicitly published, consent-gated histories those apps own. It is
a static `index.html` plus a Vercel configuration (`vercel.json`) and a route
manifest (`routes.json`). It owns no user data and runs no application logic of
its own.

A proposal was raised to evaluate whether `classifier.dev` (a probabilistic
text-classification service) belongs in this repository. An audit of the entire
repository was performed to locate any genuine semantic text-classification
workload.

## Audit findings

The repository contains no workload that requires semantic text classification:

- The routing surface is a fixed set of seven exact path prefixes — `/pulse`,
  `/arise`, `/french`, `/forq`, `/reflect`, `/revise`, `/rapport` — each mapped
  one-to-one to an upstream entry in `routes.json` and `vercel.json`. Two of
  those upstreams (Reflect, Rapport) are currently unverified; see the README.
- There is no free-text input anywhere in the shell. The only user interaction
  is clicking a link on the landing page.
- There is no feedback, telemetry, logging, or analytics pipeline whose records
  would need categorisation.
- The tests assert routing consistency and localStorage key namespacing; none
  of them performs text analysis.

There is also no developer-only classification workload (for example triaging
feedback or log records), because the shell collects none.

## Decision

Routing remains deterministic. No `classifier.dev` dependency, client, SDK,
environment variable, or runtime hook is added — for production use or for
developer-only use.

Concretely, nothing in this repository may make any of the following depend on a
probabilistic classifier:

- page routing or link targets in `index.html`;
- Vercel redirects or rewrites in `vercel.json`;
- the route manifest in `routes.json`;
- Pulse data sharing or the consent-gated storage keys;
- localStorage interoperability between the apps;
- deployment selection or rollback.

The exact routes above continue to be configured to resolve by string-prefix
match only.

## Rationale

- **Correctness.** Every route has exactly one known destination chosen at
  deploy time. A probabilistic classifier adds a failure mode (misrouting to the
  wrong app) with no compensating benefit.
- **Privacy posture.** Pulse's guarantee is that data is read only with explicit
  per-app consent, from the one storage key each app publishes. Sending request
  or user text to a third-party classifier would weaken that posture for no
  functional gain.
- **Simplicity.** The shell is deliberately a static file plus rewrites.
  Introducing an external inference dependency adds latency, an availability
  dependency, secrets management, and cost.

## Consequences

- The repository keeps zero runtime dependencies and no classification code.
- If a genuine semantic-classification need ever emerges (for example,
  developer tooling to triage written feedback), it must live in a separate,
  clearly marked developer-only package with no import path from the runtime
  shell, and it must never influence routing, rewrites, Pulse data sharing,
  storage keys, or deployment selection. Any such proposal requires a new ADR
  superseding this one.
- Revisit this decision only if the routing table becomes user-extensible or
  the shell begins accepting free-form input.
