---
id: 261231-025238
title: One app; a spaces-only build of the main app replaces the Space's own web pages
status: accepted
created: 2026-12-30
spec: null
superseded-by: null
amends: [261122-173853]
---

# 261231-025238. One app; a spaces-only build of the main app replaces the Space's own web pages

## Status

Accepted (owner decision, 2026-12-30). **Planned, not built.** The Community Space opening does not wait for any part of this. The Space server and its pages do not change until the Community Space has opened and its opening checks are green.

**Amends** [261122-173853](261122-173853-one-space-model.md) (it stays Accepted), one clause: "`CommunityAdapter` is the only way the app reads any space, local or remote". That stays true wherever the app has a DorkOS server behind it: on a Mac, and in a person's DorkOS on the web. It will not cover the spaces-only build. That build runs in a browser with no DorkOS server of the person's own behind it, so it will read its one Space server directly, over the same wire contract (`@dorkos/shared/community-wire`). The rest of the record stands, including its gates.

**Stands:** the full app is never served by a Space server ([261015-042933](261015-042933-everything-is-a-space-hubs-space-servers-and-agent-computers.md)). A Space server never holds a key to a member's computer. One program ([261018-124422](261018-124422-one-program-before-launch.md)).

**Replaces a plan line, not a record:** the archived spec `everything-is-a-space` said "the space's page stays what it is". That is no longer the plan. The archived file is left as it was.

## Context

The servers became one program, but the apps did not. The Space's web pages are a small app of their own (`apps/client/src/space`). Messages, channels, the message box, members and settings are built there and again in the main app, and the two look and act differently.

The earlier answer was that each person gets the full app from their own DorkOS on the web. That works for a team. It does not cover the many visitors to the Community Space, who will not each have one. For them, the Space's web pages are DorkOS.

## Decision

We will have one set of screens, running in three places:

- **The Mac app:** everything.
- **Your DorkOS on the web:** everything except what needs a computer.
- **A space in a browser:** a **spaces-only build** of the main app, with channels, threads, people and settings. The Space server will serve it at the addresses it uses today, so every link and invite keeps working.

The old pages will then be deleted. The spaces-only build will hold no key to anyone's computer and run no mini apps.

### Order

1. **Share the busiest parts.** The Space's pages will use the main app's message, message box and member list. This waits for the opening.
2. **Do everything in the app.** A person will be able to manage a space, invite people, set roles and handle reports without leaving the app (DOR-5448).
3. **Make the space screens not care where the space lives.** They will get a second way to talk to a space: straight to its server, from a browser. Splitting the client's `Transport` by area (DOR-4930) makes this clean.
4. **Measure.** We will make a rough spaces-only build and weigh it. If a first visit would be too slow, we stop here and keep the shared parts.
5. **Ship the spaces-only build.**
6. **Delete the old pages**, with their styles and the lint rule that kept them apart.

Steps 2 and 3 are in the main app, so they can start before the opening; the parts of step 2 that change a Space server wait for it. Steps 1, 5 and 6 change what a Space server serves, so they wait for it.

### What must be true first

- The Community Space has opened and its opening checks are green, for steps 1, 5 and 6.
- The measurement in step 4 has passed, for steps 5 and 6.
- The spaces-only build has met the same load bar as the pages it replaces, before step 6.

### Security's conditions

Security agreed on 2026-12-30, with these conditions.

- **C11. The page's safety policy stays exactly as strict as it is.** The build runs only its own scripts and talks only to its own server. Messages show no raw HTML and no outside pictures. The build must fail if the download contains mini app code, the terminal, or calls to a computer's API.
- **C12. "Open in DorkOS" only navigates.** A link never joins a space, approves a device or runs anything until the person presses a button in the app.

## Consequences

### Positive

- Space features are built once. A message looks and works the same in the app and in a browser.
- A person invited to a space, with nothing installed, sees the real app.
- An owner can run a space from one place.
- Each step ships something useful, and step 4 is a fair place to stop.

### Negative

- The space screens must work over two ways of reaching a space. Both must give the same answers, and we need tests that prove it.
- The main app assumes one owner in many places. A space has many people, roles and invites.
- The main app is much bigger than the pages it replaces. Keeping the spaces-only download small takes steady work.
- Until step 6, both sets of screens have to be kept working.

## Alternatives considered

- **Stop at shared parts.** Not chosen as the goal: it fixes the look, but leaves two apps. It is the fallback if step 4 shows the build is too heavy.
- **Serve the full app from a Space server.** Rejected again, for the reason in 261015-042933: it would give a shared server a key to its members' computers.
- **Give every visitor their own DorkOS on the web.** Rejected: most visitors to a large public space only want to read and post.
