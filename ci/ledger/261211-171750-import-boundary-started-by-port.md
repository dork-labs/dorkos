---
id: 261211-171750
title: The services import boundary names the started-by store a port (C13-2)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5152 (step C13-2) moves who-started-which-chat (`session_started_by`)
from `services/session/origin/` to the space side,
`services/conversations/chat-origin/session-started-by-store.ts` (spec
`computer-side-starts-alone` §6). Five readers in four other domains (tasks,
rooms, extensions, the work graph) read it through the boot-wired store, as
they read it before from `session`. A folder move cannot relabel those edges
(`import-boundary.moves.json` takes only a move into a new domain), so the
store joins `PORTS` in `apps/server/eslint-rules/import-boundary.js`: an
import into it makes no edge. It is a leaf: it imports no domain except for
types, and a new chat's birth (the computer side's half, in
`session/origin/chat-start-birth.ts`) is handed in by the Mac's boot
(`setChatBirths`) rather than imported. The `X -> session` pairs those
readers held fall by `--update`; no pair is added or raised.

Hypothesis: the boundary's pairs only fall with this move, and a reader that
reaches past the store into `conversations` still counts. Revert, with the
entry, if the store ever needs a value import from another domain; the
architect (t1m) reads the entry.
