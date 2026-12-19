---
id: 261219-234651
title: Team capture may load a masked recorder in the app, only when a person turns it on
status: proposed
created: 2026-12-19
spec: team-capture
superseded-by: null
amends: [260713-143958]
---

# 261219-234651. Team capture may load a masked recorder in the app, only when a person turns it on

## Status

Proposed. Amends ADR `260713-143958`, one clause only: "no autocapture in the app" and that the
app's surfaces (web, desktop, Obsidian) never embed a vendor SDK. Those still hold for every
install where team capture is off, which is every install DorkOS publishes. Everything else in the
parent stands: one owned ingest for tiers 1 and 2, curated named events, the key for the opt-in
telemetry project only in site env.

## Context

The DorkOS team wants session replay and autocapture on its own installs (DOR-3029, tier 3).
Replay needs a recorder in the page; there is no server-side way to see layout and clicks. The
parent ADR bans any vendor SDK in the app to keep keys out of the client and to stop silent
collection. Those reasons still apply to users.

## Decision

We will allow `posthog-js` in `apps/client` for team capture only. It is loaded by a dynamic
import after the server reports team capture on, so it is not in the main bundle and does not run
on any install where it is off. It sends through the local server, which adds the key and checks
the switch, the 14-day timer and the kill switches on every request. The recorder runs with every
text, input and attribute masked, and message, canvas, browser, file and terminal areas blocked.
It sends to its own PostHog project. Only a person can turn it on (spec `team-capture` §2).

## Consequences

### Positive

- The team can see how its own installs are used, without recording anyone's words.
- The key still never reaches the browser, and the server can stop capture mid-session.

### Negative

- The client gains a vendor dependency and a lint rule plus tests to keep masking closed.
- Any new screen must use the shared content wrapper or it is masked anyway (safe, but less
  useful replay).
