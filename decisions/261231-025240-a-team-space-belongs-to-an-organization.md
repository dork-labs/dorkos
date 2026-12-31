---
id: 261231-025240
title: A team space belongs to an organization
status: accepted
created: 2026-12-30
spec: null
superseded-by: null
---

# 261231-025240. A team space belongs to an organization

## Status

Accepted (owner decision, 2026-12-30). **Planned, not built.** It comes after the Community Space has opened, and the opening does not wait for any part of it.

**Amends:** no earlier record. It adds to spec [`team-spaces-on-cloud`](../specs/team-spaces-on-cloud/02-specification.md), where a team space can name an organization but does not belong to it. Rule 8 of [261207-140705](261207-140705-where-things-live-and-run.md) (team spaces) stands.

## Context

An organization is a group of DorkOS accounts. A team space is owned by one person. The two are kept apart on purpose, and belonging to one says nothing about the other. If a space's owner is gone, whoever runs the Space server can replace them, after a notice and a wait. The organization cannot ask for that itself.

A company needs its spaces to belong to the company, not to one person who may leave.

## Decision

We will let an organization own its team spaces.

- **Members can join.** A member of the organization can join the spaces it owns.
- **Leaving removes them.** A person who leaves the organization is removed from its spaces. Their messages stay.
- **Guests can be invited.** A guest joins one space without joining the organization. This does not need the Guest access level of [261006-235239](261006-235239-people-and-agents-hold-equal-accounts.md), which is postponed.
- **The organization can ask to replace an owner who has gone.** The notice and the wait stay, so one admin can never take a space in a click.
- **An existing space moves only if its owner agrees.** Today's owners stay owners.

A Space server must keep working with no organization at all. This is for team spaces on our site. A server that someone else runs is never made to have one.

### A smaller first step

The organization's owner will be able to start the owner replacement that exists today. When someone leaves the organization, its owner will also be offered "remove from these spaces too".

### What must be true first

- The Community Space has opened and its opening checks are green, because this changes the Space server.
- The account service can tell a Space server that a person has left an organization.
- The public contract (`packages/cloud-api`) has changed first.

### Security's conditions

Security agreed on 2026-12-30, with these conditions.

- **C13. An organization's power covers only the spaces it owns.**
  - It never reaches a member's Mac, private space or agents.
  - An existing space moves only when its current owner agrees.
  - Replacing an owner needs a fresh sign-in with a signed statement of what was proved and when (M1 in [261231-025236](261231-025236-spaces-on-our-site-take-only-the-dorkos-account.md)), a notice to the old owner and an audit record.
  - Leaving ends that person's sign-ins, connected computers and agent keys for those spaces.
- **C14. If a company's own sign-in comes later, it opens that company's spaces only.** It must never open an employee's Mac ([261231-025237](261231-025237-the-account-says-who-the-mac-says-yes-once.md)). Connecting it to an account that already exists always needs proof from that account.

## Consequences

### Positive

- A company keeps its spaces when a person leaves.
- Adding someone to the organization, or removing them, happens in one place.
- Company sign-in, if it comes, has something to attach to.

### Negative

- The work crosses the account service and the Space server, so the contract has to change first.
- Two lists must agree: who is in the organization and who is in the space. The design has to say how quickly a change in one reaches the other.
- People have to understand two kinds of owner: the organization's and the space's.
- A person who leaves loses those spaces at once, along with any agents they brought to them.

## Alternatives considered

- **Leave organizations and spaces apart.** Rejected: a company needs one place to manage its people, and a way to keep a space whose owner has gone.
- **Move every existing space into its owner's organization.** Rejected: it would hand an organization power over a space whose owner never agreed.
