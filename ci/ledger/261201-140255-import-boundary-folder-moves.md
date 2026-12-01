---
id: 261201-140255
title: the services import boundary reads a declared folder move as a relabel
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Hypothesis: a pure folder move passes the import-boundary ratchet, and a move that adds one real import
still fails it. Today any move that gives a folder its own domain fails CI's `pnpm ratchet --base`,
because its relabelled pairs read as pairs added by hand (T17a, DOR-5233, moving
services/session/private-messages to services/private-messages, is the first).

A move is declared in apps/server/eslint-rules/import-boundary.moves.json (old folder, new domain,
ticket), never in a flag. With --base, the checker re-reads the base tree with the moved files counted
under the new domain on both sides, shifts the base's baseline by exactly that relabel, and runs the
normal raised test (scripts/import-boundary/moves.mjs). An entry applies only while the base lacks the
new domain. Once the move lands, the stale entry is ignored with a ::warning:: naming its owner
(architecture, t1m), so it never blocks a pull request that did not touch it; it fails only when a pull
request adds or edits an entry already stale against the base. Cleanup is the move's follow-up or the
weekly ratchet pass.

Rows (scripts/**tests**/import-boundary-moves.test.ts): a pure move passes, the same tree without the
move reads as four added pairs, a move plus one import fails, a stale entry on the base warns and passes,
and a stale entry added or edited here fails.

Measure: the T17a move PR passes the ratchet with its one entry and no hand-added pair, and the PR after
it passes with a warning. Revert if a move ever needs a hand-added pair to pass, or if the warning is
ignored for more than a week.
