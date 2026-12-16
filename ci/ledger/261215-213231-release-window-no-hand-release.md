---
id: 261215-213231
title: release-window drops the transitional hand release; only the back-merge changes VERSION on main
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

#4966 let a person's release PR change VERSION on main while the repository
variable `RELEASE_HAND_PR` named it at its exact head. Security ruled (Dec 1)
that this path lives only until the release procedure stops bumping VERSION on
main by hand (DOR-5612). The hand release is what made a release hold main:
other PRs were held by hand while the release PR waited, and holds leaked
(DOR-5707).

Releases now publish from GitHub with no npm token (Trusted Publisher on all
three packages, Dec 15), cut by the daily release, and its merge-tail app
back-merges the tagged release commit. So `release-window` rule 2 now passes
only that proven back-merge. Any other author's PR that changes VERSION on
main is refused, whatever `RELEASE_HAND_PR` or `MERGE_FREEZE` says, and the
refusal points at the daily release. The variable is no longer passed to the
check or read; the stale-variable warning and the per-use notice go with it.

The required check, its triggers and its timing do not change, and the
back-merge proof is untouched: hygiene. Revert if a release cannot reach main
through the back-merge and a hand release is needed again.
