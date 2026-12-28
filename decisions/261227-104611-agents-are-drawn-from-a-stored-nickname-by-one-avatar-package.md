---
id: 261227-104611
title: Agents are drawn from a stored nickname, by one avatar package
status: accepted
created: 2026-12-27
spec: null
superseded-by: null
---

# 261227-104611. Agents are drawn from a stored nickname, by one avatar package

## Status

Accepted 2026-12-27 (DOR-3065). Behind the Block Buddies experiment, which is off by default.

## Context

An agent's face was one of a few dozen emoji on a colour, both picked from its id. With more than a handful of agents, faces repeat, and an emoji cannot show what an agent is doing: a dot in the corner has to. Block Buddies (`blockbuddies` on npm, MIT code and CC0 art) draws a different small block face for each name, and the same face can work, ask or show an error.

Three things had to be settled: what a face is drawn from, how the app depends on the package, and how much a face may move.

## Decision

**A face is drawn from the agent's stored `nickname`, and nothing else.** The server writes it once, into the agent's `agent.json`. The agent's id never reaches the drawing, and neither does its display name, so renaming an agent leaves its face alone. No API changes a stored nickname. Letting a person choose another buddy is a later feature with its own warning.

**The app knows a shape, not a package.** `AvatarPackage` (`shared/lib/avatar-package/types.ts`) says what a set of drawings can do. In the app, one module imports `blockbuddies`, loaded only when the experiment is on. The server uses only the package's list of names, to write a nickname. Every avatar goes through `IdentityAvatar`, in this order: photo, buddy, emoji, letter.

**A state changes the pose, never whose face it is.** The state is also said in words, and needing you or an error adds a ring. It is never shown by colour alone. Under 24 pixels a working face keeps its resting pose, because the working pose slides an eye under the tile's rim.

**The still drawing is the truth, and movement is laid over it.** One engine (`shared/lib/avatar-motion/`) puts a canvas over a still face, plays one short clip that starts and ends on a still pose, and takes the canvas away. A face at rest costs nothing. Only these move:

- a change of state, once;
- a face that needs you, briefly every 12 seconds, unless its row is already open;
- a working face of 48 pixels or more, and at most eight at once;
- a blink, at 48 pixels or more;
- an entrance, once per agent per session, and never in a list or history.

All of it stops while the window is hidden or not in use. "Animate avatars" in Settings → Appearance is On, While working or Off on each device. While working moves a face only as work starts, goes on and ends. The slow breathing around a new agent's first greeting is older than this engine and outside it; a buddy breathes only when the setting is On. The computer's reduced-motion setting always wins.

## Consequences

### Positive

- An agent keeps its face through renames and on every screen.
- Another package can replace Block Buddies by fitting one interface, with no change to any screen.
- With the experiment off, the app loads no drawings and every avatar is drawn as before.

### Negative

- Faces depend on the package drawing the same name the same way forever. Pinned test values catch an upgrade that changes one.
- The clip lengths in `block-buddies.ts` follow the renderer's own timing, so a renderer upgrade may need them checked. A test compares both ends of every clip with the still drawing.
- An agent's chosen colour and emoji are not shown while its buddy is.
- Many large faces cost more than we aimed for. The aim was 3% of one processor core for 100 idle faces and 7% for 250 with eight working. Measured in Chrome (page and graphics processes together), 100 idle faces at 96 pixels took 9.1%, and 250 at 48 pixels with eight working took 18.3%. Five idle faces at 96 pixels took 1.7%, 100 at 28 pixels took 0.2%, and a window not in use about 0. No screen comes near the first two. **A screen that shows more than eight faces at 48 pixels or larger must first cap all movement at eight faces, blinks included.**

## Alternatives considered

- **Draw from the agent's id.** Simpler, with nothing to store, but the face could never be changed on purpose, and the id would become part of a picture.
- **CSS or Web Animations on the drawing's parts.** A buddy's blocks slide past each other and its eyes change shape, which the package already computes for a canvas. Rebuilding that in CSS would be a second renderer.
- **Redraw the SVG on every frame.** The browser would parse new markup up to 60 times a second for each face.
