---
id: 261227-005441
title: A push whose previous commit cannot be fetched runs the macOS Codex suites
kind: hygiene
status: proposed
actor: agent
gates: [wf.codex-binary-macos.scope]
prs: []
ratchet-release: []
field-changes: []
---

Follow-up to 261226-224724, from its Security read. On a push to `main`, the scope step compares with the
commit before the push. When that commit could not be fetched it compared only the push's last commit, so an
earlier commit that touched Codex could go unseen and the macOS suites did not run. 261226-224724 makes a
stalled fetch fail after 60 seconds, where it used to recover or time the job out, so this path is likelier now.

A failed fetch now answers "run the suites", like every other doubt in that step. A push with no usable
previous commit (empty or all zeros) still compares the last commit alone. This affects only the run after a
merge: each commit was already judged on its pull request and in the queue.

Pinned in `scripts/__tests__/codex-macos-workflow.test.ts`. Too rare to set a rate target. Evaluate Jan 9 with
261226-224724. Revert if the macOS suites run on pushes whose previous commit was reachable.
