---
id: 261215-195850
title: With sign-in off, the person at this computer is the owner
status: accepted
created: 2026-12-15
spec: null
superseded-by: null
amends: null
---

# 261215-195850. With sign-in off, the person at this computer is the owner

## Status

Accepted (Dorian, #dorkos-app, 2026-12-15: "If sign in is turned off, then we shouldn't need somebody signed in to interact.")

## Context

DorkOS can run with no owner account: sign-in off, nobody to sign in as. The front door already treats the person at this computer as the owner there (`personHereRefusal`, `personSessionRequired` false with no owner, DOR-505, DOR-3330). Other checks asked for more: `personProof` (`services/todos/caller.ts`) wanted the owner's signed-in session, which an install with no owner can never have. So the person at the Mac was refused "Run again" on a to-do, reassigning or editing an agent's to-do, picking a folder, a mini app's forward, and finding their browsers, and every to-do they wrote was lowered to the stranger's bound. The app told them to sign in as an owner who does not exist.

## Decision

On an install with no owner account, a request that passes the front door's own rule (`personHereRefusal`: at this computer, the gate open, no agent identity, no approval token, no program credential) and the person bar's trusted-`Origin` test (no `Origin`, or one of DorkOS's own; never `Sec-Fetch-Site: cross-site`) proves the person, exactly as the owner's sign-in does. One function decides it, `ownerlessPersonHere` in `services/todos/caller.ts`, and `personProof` uses it, so every check that reads `personProof` or `context.request.ownerProven` follows. The hand routes that asked for a session cookie themselves (mini app forward, finding your browsers) ask it too. The owner lookup fails closed, and once an owner account exists only their sign-in proves the person again.

Agents, approval tokens, program keys, other sites' pages, the relay and other devices stay refused, as today. "At this computer" is the gate classifier's own answer, so a container's published port, which it places here only with a signed-in session, stays refused with no owner.

This reverses, for installs with no owner account only, DOR-3088's "only the owner's cookie proves the person" and Security's #3460 allowance, which let the unproven person finish their own to-dos but never start a turn. Two places keep their own bar on purpose: watching the agent's browser (bound to a sign-in session, behind a flag) and the sharing card's "shown" record (a consent record that must prove the app, not a program here).

## Consequences

### Positive

- With sign-in off, the person at the Mac can do everything the owner can, in every place, with one rule.
- No copy tells a person to sign in as an owner who does not exist.
- To-dos the person writes carry the person's authority and are not charged to the shared unproven cap.

### Negative

- With sign-in off and no owner, a program on this computer that sends no agent header and no key reads as the person in these places too. That is the DOR-505 limit the front door already accepts; turning on sign-in closes it.
