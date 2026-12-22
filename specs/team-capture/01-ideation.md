---
slug: team-capture
id: 261219-234557
created: 2026-12-19
status: ideation
linearIssue: DOR-3029
---

# Team capture: ideation

## The ask

DOR-3029, tier 3 of the data policy. The DorkOS team wants to watch how its own copies of DorkOS
are used: session replay, autocapture and analytics tied to the account. It must never reach a
user who did not choose it, never record other people's words, and never stay on by accident.

Tiers 1 and 2 do not change. Every channel there stays off until the user turns it on, there is
still no autocapture, and tier 2 grows only by named events listed on the public telemetry page
first.

## What exists today

- **No browser SDK in the app.** `apps/client` has no `posthog-js`. ADR `260713-143958` says the
  app never embeds a vendor SDK and has no autocapture; app events go through the server. ADR
  `261122-133041` repeats it. Team capture needs a narrow amendment (draft ADR `261219-234651`).
- **The person-only door already exists.** `telemetryDoor()` and `requireTelemetryFrontDoor()`
  (`apps/server/src/services/telemetry/sink/telemetry-doors.ts`) hold the destination doors
  (DOR-5000), "Forget this install" (DOR-5010) and the account-link switch (#5896,
  `services/telemetry/account-link/`). They refuse agents, program keys, other computers and
  extensions, and have no MCP surface.
- **Config doors are already shut for `telemetry.*`.** `refuseTelemetryConfigPaths()`
  (`services/core/operator/dedicated-paths/telemetry-paths.ts`) and `CONFIG_WRITE_POLICY`
  (every `telemetry.*` leaf is `operator-only`) cover PATCH /api/config, `config_patch` and
  `dorkos config set`.
- **Secrets have a home.** The encrypted credential store, used by telemetry destinations
  (`sink/destination-store.ts`): config keeps a `file:` reference, no answer carries the value.
- **Nothing is marked for masking.** No `ph-no-capture`, `ph-mask` or `data-*` capture marks
  exist anywhere in the client.
- **No notion of a "team install".** No env flag or build marks one. `TeamMemberSchema` in
  `packages/shared` means people on one install, so the code avoids the bare word "team".

## Options considered

### How an install becomes a team install

1. **A team project key plus the person-only switch (picked).** The switch does nothing without
   a key for the team's own PostHog project. No released build carries that key. A person pastes
   it in the turn-on sheet (stored in the credential store), or a server operator sets
   `DORKOS_TEAM_CAPTURE_KEY`. Three deliberate steps, then a timer that turns it off again.
2. A build flag baked into team-only builds. Rejected: the team runs released builds (dogfood),
   and a second build line costs more than it saves.
3. An allowlist of DorkOS accounts. Rejected for now: it ties a privacy switch to the cloud
   account and adds a network check to every start. Could come later.

### How replay reaches PostHog

1. **Through the server (picked).** The browser recorder posts to a local route; the server adds
   the key, checks the timer and forwards. The key never reaches the browser, and the server can
   cut capture off mid-session. Matches the spirit of ADR `260713-143958` (app traffic goes
   through the server).
2. Straight from the browser to PostHog. Simpler, but the key sits in the page and an expired
   timer only bites on the next load. Kept as the fallback if phase 2's spike shows the
   recorder cannot run through a proxy.

### How masking fails closed

1. **Mask all text, all inputs and all attributes; unmask only marked app chrome (picked).**
   Unmarked means masked. Content areas (messages, canvas, browser tab, files, terminal) are
   blocked outright, so replay keeps their box and the clicks, not what is inside.
2. Mask a list of sensitive places. Rejected by Security's criterion 3: a list fails open the day
   someone adds a screen.

## Open questions carried into the spec

Cost and keys are Dorian's (spec §9). Badge place and look are the Designer's (spec §5).
