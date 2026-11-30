---
id: 261130-200151
title: Security's main path list gains the daily release's driver and the review scripts
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

# The daily release's driver and the review scripts join the Security path list

- **What:** `^scripts/(daily-release|classify-review-failure|review-gh|review-mode|security-verdict-check)\.sh$` and `^scripts/ci/(tag-is-on-main|release-branch-contents)\.sh$` join the Security path list in all three homes (the gate workflow, the fixture and the approval helper's list), with parity rows whose look-alikes are each script's own test or fixture.
- **Why:** these scripts drive the daily release (DOR-5574) and the review and security-verdict workflows, so changes to them belong in Security's daily sweep set beside the workflows that run them.
- **Hygiene:** a `security-gate.yml` edit; no permission, secret, token or job changes.
- **After merge:** Security syncs the host classifier; the installed approval helper needs Dorian's reinstall (SETUP.md §4), batched with the other path-list changes.
