---
id: 261230-021508
title: Mac notifications open the chat to allow a request
status: accepted
created: 2026-12-29
spec: null
superseded-by: null
amends: 260819-234830
---

# 261230-021508. Mac notifications open the chat to allow a request

## Status

Accepted 2026-12-29. Decided by DorkOS PM.

Amends [260819-234830](260819-234830-os-notifications-join-the-periphery.md) on one point: the Allow action on a Mac notification, in "Electron native notifications (with Allow/Deny actions and inline Reply for asks)". Everything else in that record stands, including the tiers, Deny and inline Reply.

## Context

A Mac notification for a pending approval has room for a short line and a button or two. The chat has room for the whole request, with its answers beside it. A click on the notification already opens that chat.

## Decision

A Mac notification for a pending approval has one action, Deny. A click opens the chat, where the person can read the request and allow it. Inline Reply for a simple question stays as it is.

Allowing happens in the chat, beside the request. A notification stays short because it can appear on a locked screen.

## Consequences

### Positive

- The request and the button that allows it are always in one place.
- Notification text stays short, with no tool input in it.

### Negative

- Allowing takes a click to open the chat, then a second one there.
