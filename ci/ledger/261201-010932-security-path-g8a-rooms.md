---
id: 261201-010932
title: Security's main path list gains the files that make or pick a room viewer (member checks G8a)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Member checks step G8a (DOR-5150) adds the room viewer (spec `member-checks` §8.4):
the value a rooms method is told who is viewing with, made only by the makers in
`services/core/member-checks/member-gate.ts`. Twenty-one entries join
`security-gate.yml`'s `SECURITY_PATH_PATTERN`, its regex fixture and `Policy.swift`,
each on its own line, all under `apps/server/src/`. They cover the files that make or
pick a viewer, or build the author it is for, as the later G8a steps wire them
(spec §14):

- the rooms service and its parts: `services/rooms/service/`, `services/rooms/messages/`,
  `services/rooms/manage/room-directory.ts`, `services/rooms/room-service.ts`,
  `services/rooms/room-capabilities.ts`, `services/rooms/visible-rooms-for-caller.ts`,
  `services/rooms/ensure-team-room.ts` and `services/rooms/index.ts`;
- the local community, Direct chats, reseating and hand-offs:
  `services/communities/local/`, `services/rooms/direct-chat/`, `services/rooms/reseat/`,
  `services/rooms/handoff/`;
- single files that name an author for a viewer: `services/rooms/follow/room-follow-service.ts`,
  `services/rooms/handles/rename-author-handle.ts`,
  `services/rooms/attachments/protected-file-checks.ts`, `services/core/links/link-lookups.ts`,
  `services/canvas/doc-channel/http-composition.ts`,
  `services/canvas/doc-channel/writes/authority-policy.ts` and
  `services/session/browser-seat/ui-control.ts`;
- the startup steps that compose the rooms and route connector events into them:
  `startup/steps/rooms.ts`, `startup/steps/connector-services.ts`.

Main list only. Each entry has a row in the gate's path-list test and a look-alike that
must not match. Three look-alikes in `security-path-parity.test.mjs` that sat inside the
new folders moved outside them, each keeping what it checks. A server test holds every
file that calls a maker to this list. Nothing measurable should move. Revert only with
the files.
