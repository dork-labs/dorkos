---
id: 261202-000321
title: release-window rule 2 accepts a VERSION change on main only as the merge-tail app's proven back-merge
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.release-window.release-window
prs: []
ratchet-release: []
field-changes: []
---

The last go-live item Security named before `DAILY_RELEASE_LIVE=on` (plan-one-release-path §4 and
Decisions, Q9; t2d, Dec 1).

**Baseline.** Rule 2 of `scripts/release-window-check.sh` let any PR that changed VERSION pass on
the PR, and in the queue required only that it was alone and that the previous release was on npm.
With the daily release, the only VERSION change main should take is the back-merge PR
`release-backmerge/vX.Y.Z` that `scripts/release/backmerge.ts` writes and the merge-tail app opens.

**Change.** A PR into main that changes VERSION passes rule 2 only when (a) its author is
`dorkos-merge-tail[bot]` (a Bot) and its head is `release-backmerge/vX.Y.Z` in this repository,
(b) its files (pulls/N/files, with the count checked against `changed_files`) are only the release
files that `plan.ts` and `backmerge-pick.ts` write, (c) VERSION at the head is X.Y.Z and npm has it,
and (d) each file matches tag vX.Y.Z's commit: the same blob for VERSION and the changelog files, X.Y.Z
in the version field of the five manifests and the API document (whose other fields equal the merge
base's), absent at the tag for each deleted fragment or archive, and only `next` notes the tag shipped
stamped in `agent-release-notes.ts`. Everything is read through the API as data. Any read that fails
exits 2 with the read named. The workflow passes the event's author, head repository, head ref, head
SHA and base ref as env; in the queue they come from pulls/N, and the alone rule stays. A PR into
`release/v*` is unchanged (release-branch-contents judges it). The release done by hand passes only while
`MERGE_FREEZE` names its PR (a separate path, kept until `release.md` stops bumping VERSION on main).
Rule 3 is unchanged.

**Security's ruling on #4966 (t2d).** The hand path is transitional: `MERGE_FREEZE` is only the
repository variable (`vars.MERGE_FREEZE`, passed as env by main's copy of the workflow), and each
pass prints a `::notice` and a job-summary line naming the PR, not the freeze text. The API document
must change only its one `"version": "<old>"`, byte for byte, and the notes file only its stamped
version lines. `scripts/test-release-window-(check|backmerge).sh` joined Security's path list in all
three homes, with hit and near-miss rows in `.github/scripts/security-path-release-window.test.mjs`.

**Target.** Rows in `scripts/test-release-window-backmerge.sh` for each refusal in (a)–(d), the
accept, failed reads, a PR without a VERSION change, a PR into `release/v*`, the hand release, and
the queue, plus a freeze naming another PR, an unset or blank one and the freeze-everything form
passing no hand release; each rule was broken by hand and a row failed. The first live back-merge passes
release-window on its PR and its queue entry.

Revert if release-window passes a PR into main that changes VERSION and is neither the app's
back-merge nor a PR that `MERGE_FREEZE` names, or refuses a back-merge that `backmerge.ts` wrote
from a published, tagged release.
