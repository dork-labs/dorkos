---
id: 261129-034949
title: mac-browser-reading opens the browser at its new address
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-4982 batch 6 renames the local browser's open and sign-in doors:
`POST /api/local-browser/open` is now `POST /api/local-browser/windows`, and
`POST /api/local-browser/sign-in` is now `POST /api/local-browser/sign-in-window`.
The old addresses answer 404, with no alias.

`.github/scripts/mac-browser-reading/reading.mjs` called both old addresses. It
now calls the new ones, with the same methods and bodies. Nothing about the job
changes, so nothing measurable should move: hygiene.

Revert if the Mac browser-reading job fails with a 404 from `/api/local-browser/`
after this lands.
