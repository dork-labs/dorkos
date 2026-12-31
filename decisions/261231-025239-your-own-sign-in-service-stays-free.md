---
id: 261231-025239
title: Signing in with your own sign-in service stays free for people who run their own server
status: accepted
created: 2026-12-30
spec: null
superseded-by: null
---

# 261231-025239. Signing in with your own sign-in service stays free for people who run their own server

## Status

Accepted (owner decision, 2026-12-30). This is a promise about what stays in the open source. The settings screen and the rest of the work named here are **planned, not built**. The Community Space opening does not wait for any of it.

**Amends:** no earlier record. The context of [0320](0320-optional-local-login-required-on-exposure.md) noted that other products hold company sign-in back from their open source. This record says what we do for OIDC.

## Context

A Space server that someone runs for themselves must work without us. It has accounts of its own, and its settings already accept a sign-in service that uses OpenID Connect (OIDC), the common standard for letting one service sign people in to another. "Continue with DorkOS" uses the same code. Nothing written down said whether that would stay free. Someone choosing a server for their team needs to know before they depend on it.

## Decision

We will keep two ways to sign in free, in the open source, for people who run their own server:

1. **Accounts on that server.**
2. **Their own sign-in service, over OIDC.**

They will not need a DorkOS account for either one.

**SAML** (the older company sign-in standard) and **staff-list sync** (adding and removing people from a company's list) are not part of this promise. We will decide about them when someone asks.

A settings screen for the sign-in service is planned, so the server's owner can fill it in and test it without editing settings by hand. A Mac that signs people in through a company's own service is not part of this plan.

### What must be true first

Nothing blocks the promise. The settings screen changes the Space server, so it waits until the Community Space has opened and its opening checks are green.

### Security's conditions

Security agreed on 2026-12-30, with one rule.

- **C10. A person is known by the sign-in service and that service's own fixed id for them.** The server's owner is set at the server. Signing in first never makes someone the owner.

## Consequences

### Positive

- A team can choose to run its own server and know this will not be taken away.
- One path for our account and for anyone else's sign-in service means one thing to test and keep safe.
- It keeps the open source complete for people who use none of our sites.

### Negative

- It is hard to take back once people depend on it.
- We have to support sign-in services we do not run and cannot test in full.
- A server's owner needs a way back in when their sign-in service breaks, so accounts on the server have to keep working too.

## Alternatives considered

- **Hold it back from the open source.** Rejected: it is the same code as Continue with DorkOS, and a basic, safe way to sign in should not be held back.
- **Promise SAML and staff-list sync too.** Not now: nobody has asked, and a promise made early is hard to change.
