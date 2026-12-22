---
id: 261221-203718
title: release-postpub posts a verdict its record job lost, and each comment names the tag's commit
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.release-postpub.due
  - wf.release-postpub.check
  - wf.release-postpub.record
prs: []
ratchet-release: []
field-changes: []
---

QA's two follow-ups on entry 261221-192745.

- A lost record. If `check` uploaded its `-pass` (or `-fail`) marker but
  `record` then failed (an API error), `due` saw the marker and stood down, so
  the release-ok issue never got its comment. The marker's `verdict.txt` now
  holds `vX.Y.Z <result> <run id> <hash or ->` and the FAIL rows. Inside the
  24 hours, when an issue exists and the newest marker (PASS first) has no
  matching marker comment from github-actions[bot], `due` downloads it (it
  already has `actions: read`) and answers `due=record`: `record` posts that
  verdict, linking the run that checked, with no new check. `record` keeps
  `issues: write` only and downloads nothing. The npm gate does not apply to a
  record-only run (it posts a verdict already reached). A marker that does not
  read (or a pre-change FAIL marker with no hash) is a warning and the old path.
- Every PASS/FAIL comment names the commit the tag points at ("v0.158.1 at
  `<sha>`"). `due` reads it fresh from `git/ref/tags/vX.Y.Z` (an annotated tag
  is followed to its commit), never from a payload; `record` refuses anything
  but 40 hex characters.

Fixtures in `scripts/test-release-postpub.sh`. Nothing measurable should move on
a normal release. Revert if a record-only run ever posts a second comment for
one state, or if `due` answers `record` for a verdict that is already on the
issue.
