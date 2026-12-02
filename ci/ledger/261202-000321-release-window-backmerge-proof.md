---
id: 261202-000321
title: release-window rule 2 accepts a VERSION change on main only as the merge-tail app's proven back-merge
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.release-window.release-window
prs: [4966, 4977, 4982]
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
`MERGE_FREEZE` names its PR (a separate path, kept until `release.md` stops bumping VERSION on main; its
removal is DOR-5612). Rule 3 is unchanged.

**Security's ruling on #4966 (t2d).** The hand path is transitional: `MERGE_FREEZE` is only the
repository variable (`vars.MERGE_FREEZE`, passed as env by main's copy of the workflow), and each
pass prints a `::notice` and a job-summary line naming the PR, not the freeze text. The API document
must change only its one `"version": "<old>"`, byte for byte, and the notes file only its stamped
version lines. `scripts/test-release-window-(check|backmerge).sh` joined Security's path list in all
three homes, with hit and near-miss rows in `.github/scripts/security-path-release-window.test.mjs`.

**Security's M1 on #4966 (t2d, follow-up).** Whether a PR changes VERSION is no longer read from the
file list, which GitHub stops at 3000 files. It is VERSION's root tree entry (mode and blob; see the
tree-entry ruling below) at the PR's merge base (compare API, against its base ref) and its head, in
both modes (the queue ruling below); a failed read exits 2 and names it, and a VERSION that is not a
regular file is refused. When the blob differs, pulls/N/files must list all of pulls/N's
`changed_files` and name VERSION, or the PR is refused; that check runs only then, so an ordinary PR
of any size reads neither pulls/N nor its files, and an ordinary queue entry reads pulls/N (for its
head) but not its files. In the queue a PR that changes VERSION must be alone in its group before
the proof runs. Rule 2's per-file proof moved to `scripts/release/release-window-proof.sh` (sourced,
sparse-checked-out beside the script) so the script stays under 500 lines.

**Security's ruling on the queue (t2d, M1 follow-up).** In the queue, whether a PR changes VERSION is
the named PR's own diff (its merge base and pulls/N's head), as on the PR. A PR that changes VERSION
gets the full proof and must be alone; any other entry meets rule 3 at the group head, so an ordinary
PR queued behind the back-merge passes once its version is on npm. This holds only because each
entry's own checks gate its merge, so group mode reads `rules/branches/main` and refuses unless the
merge queue's `grouping_strategy` is ALLGREEN (a failed read exits 2). **If HEADGREEN is ever
adopted (ledger 261031-091500 proposes it), re-rule this with Security first.** GitHub names no PR
head for a queue entry under SQUASH (the group's head commit has one parent, and GraphQL's
`MergeQueueEntry.headCommit` is the group commit), so the head the group took is bound by content:
the group's head must be #N's squash commit (one parent, its title ending `(#N)`), it must change
VERSION exactly when pulls/N's head does, and on a back-merge VERSION, the changelog files and the
archive must be the same blob at the group head as at the proven PR head, with removed and
renamed-away files absent; otherwise "head moved". The five manifests, the API document and the
notes file pass the version-only checks between the group head's parent and the group head instead
(only `.version` or `.info.version`, X.Y.Z at the group head, and only stamped `next` notes), so a
dependency bump main took after the PR's merge base does not refuse the back-merge.

**Security's tree-entry ruling (t2d, after #4977).** Every file is read through its git tree entry,
never the contents API. Whether VERSION changes is its root tree entry (`git/trees/<commit>`) at
both ends, comparing mode and blob and refusing anything but 100644 or 100755; the proof's `blob_at`
reads every release file the same way (the tree of the file's folder,
`git/trees/<commit>%3A<folder>`, one read per file as before rather than a recursive read of the
whole tree), and bytes are read only as that entry's blob (`git/blobs`), VERSION for (c) and rule 3
included; a submodule or a link on the way to a folder is refused or exits 2. A 404 for a missing
commit exits 2; a missing folder is an absent file only when the commit's root tree reads. On a
back-merge the group's squash may change only the PR's listed files (from the group head's commit,
refused at 300 or more since that list may be cut short; a commit read with no file list exits 2),
and `PR_BASE_REF` must look like a branch name before it goes into the compare URL.

**Target.** Rows in `scripts/test-release-window-backmerge.sh` for each refusal in (a)–(d), the
accept, failed reads, a PR without a VERSION change, a PR into `release/v*`, the hand release, and
the queue, plus a freeze naming another PR, an unset or blank one and the freeze-everything form
passing no hand release; each rule was broken by hand and a row failed. For M1, rows in
`scripts/test-release-window-queue.sh` (which shares `scripts/release/release-window-fixtures.sh`
with the back-merge suite and joined Security's path list in all three homes), in each mode, for
more than 3000 files with VERSION missing from the list (refused), a full list that does not name a
changed VERSION, VERSION removed or not a regular file, failed blob reads at each end, and a large
ordinary change with its list cut short (passes); in the queue, a large group that changes VERSION
with its list cut short (refused). For the queue ruling: an ordinary PR behind a back-merge passes
on rule 3 and is refused while the group head's version is not on npm; a PR that changes VERSION is
proven and alone; HEADGREEN or no queue rule is refused and an unreadable rule exits 2; a group head
that is not #N's squash commit is refused; and "head moved" when VERSION or a proven file differs
between the PR head and the commit the group took. A back-merge still passes the queue after main
bumped a manifest, the API document and the notes since its merge base, and the group's squash is
refused when it changes a manifest beyond `.version`, another API field or bytes, or a note beyond
its stamp. For the tree-entry ruling, in each mode: a VERSION link whose text is the current
version, an executable VERSION, and a commit GitHub does not have; a missing tag commit read through
a folder first; a group squash that changes an unlisted file or 300 or more; and base refs that are
not branch names. After the sweep of #4982: a submodule VERSION per mode, a release file under a
linked folder, a group head commit read with no file list, and a linked VERSION on main for rule 3.
The first live back-merge passes release-window on its PR and its queue entry.

Revert if release-window passes a PR into main that changes VERSION and is neither the app's
back-merge nor a PR that `MERGE_FREEZE` names, or refuses a back-merge that `backmerge.ts` wrote
from a published, tagged release.
