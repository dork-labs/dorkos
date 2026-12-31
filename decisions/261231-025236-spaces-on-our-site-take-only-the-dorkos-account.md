---
id: 261231-025236
title: Spaces on our site take only the DorkOS account
status: accepted
created: 2026-12-30
spec: null
superseded-by: null
---

# 261231-025236. Spaces on our site take only the DorkOS account

## Status

Accepted (owner decision, 2026-12-30). **Planned, not built.** The full change comes after the Community Space has opened, and the opening does not wait for any part of it.

**Amends:** no earlier record. A Space server can still run without us ([260916-210001](260916-210001-community-is-independent-hono-node-service.md)). This is a choice about the one server we run. It widens step F1 of spec [`team-spaces-on-cloud`](../specs/team-spaces-on-cloud/02-specification.md), from team spaces to every space on our site.

## Context

A person who uses everything can hold one password for the DorkOS account, one for Spaces and one for their Mac. [0319](0319-account-first-cloud-identity-device-link.md) accepted that people may hold two credentials and asked the copy to keep them apart. On our own site, a separate Spaces password gives a person one more thing to remember. It would also be a second way in, beside any sign-in rule a company sets for its people later.

A Space server that someone else runs is different. It must work for a person who has no DorkOS account.

## Decision

We will make the DorkOS account the only way to sign in to Spaces on our site. The sign-in page will offer one button: Continue with DorkOS.

- **Big actions**, such as deleting a space, will ask the person to prove it is them with their DorkOS account, not with a Spaces password.
- **People who run their own Space server are not forced onto our account.** They keep accounts on their own server, and they can use their own sign-in service ([261231-025239](261231-025239-your-own-sign-in-service-stays-free.md)). "Who can sign in here" is a setting of each server.
- **A Space keeps its own joining rules.** The account says who a person is. Who may join stays a setting of each Space server: its invites, and the age and country box its host sets. Signing in with the account does not skip that box.
- **Two smaller steps come first.** First, the page will lead with Continue with DorkOS and put the password under "Other ways". Later, our site will stop making new Spaces passwords, once a person without one can do every protected action. Neither step needs the five things below, and neither holds up the opening.

### What must be true before the full change

1. A person can change the email on their DorkOS account.
2. There is a written recovery rule for someone who has lost every way in.
3. A person can leave and take their spaces: export them, hand them over or delete them.
4. A status page says whether sign-in is working.
5. A person can connect two emails to one account, with proof of both.

People who have only a Spaces password must also have moved over before passwords go. Their Spaces password is the proof that lets them connect a DorkOS account.

### Security's conditions

Security agreed on 2026-12-30, with these conditions on the full change.

- **M1. A fresh sign-in must carry a signed statement of what was proved and when.** The proof is a passkey, an authenticator code or a password. The statement is good for five minutes, for one action, once.
- **M2. An emailed code may make a new account, or finish joining on one.** It must never sign in to an account that already has something on it.
- **C1. Big actions will be refused for a day after a risky change to the account.**
- **C2. Our operators will have one emergency way in: a command run on the server.** It makes one link for one named operator, good once, for 15 minutes. It is recorded, and every operator is told. It is never a standing password.
- **C3. Signing out of the account must reach Spaces**, and a Spaces sign-in must stay short enough that a missed message matters little.

An email change has its own conditions: the signed statement of M1 and a day in which the old address can cancel.

Account recovery will wait seven days. It will notify the old address, every signed-in browser and every Mac on the account, and any of them can cancel. It gives back the account, never a Mac.

## Consequences

### Positive

- One sign-in for everything we run, and one place to manage it.
- A sign-in rule that a company sets later will hold for its spaces, because there is no second way in.
- Self-hosters lose nothing.

### Negative

- When DorkOS sign-in is down, a person who is signed out of Spaces waits. People who are already signed in stay signed in for as long as that sign-in lasts.
- The account becomes more important. Losing it, or having it closed, would affect a person's spaces too, which is why the five things come first.
- Anyone with only a Spaces password has to connect a DorkOS account once.
- This is hard to undo. Going back would mean asking everyone to set a password again.

## Alternatives considered

- **Keep a Spaces password as a second way in.** Rejected for our site: it helps during an outage, but it keeps the extra password and the second way in. A status page and the operators' emergency command cover the outage instead.
- **Require the DorkOS account on every Space server.** Rejected: a server someone else runs must never need us.
