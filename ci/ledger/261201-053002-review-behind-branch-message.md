---
id: 261201-053002
title: A branch behind the review workflow's last change is told to merge main, not that it edits the reviewer
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Dec 1 (t8): branches cut before #4823 and #4839 changed claude-code-review.yml (#4833, #4825) were told
"this pull request changes claude-code-review.yml" and pointed at the dispatch, though they don't touch it.
The action's own guard still refuses them, because the checkout's copy differs from main's. The `self-edit`
step now also asks whether the PR's own commits (merge base to head) change the file. When they don't, the
comment says to merge main and push. The class (workflow_edit) and the refusal are unchanged. Nothing
measurable should move. Revert if a PR that does edit the file ever gets the merge-main wording.
