---
id: 261223-153427
title: Flow's owner label is owner/founder, and check-machine-paths keeps its owner path as a named exception
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5760 (roles in public, names in private). The Linear label flow uses for "work the owner keeps"
was renamed to a role in Linear, so `.agents/flow/config.json` and `contributing/prioritization.md`
name `owner/founder`. `scripts/check-machine-paths.sh` keeps the owner's home folder and backup
drive in its list on purpose: that list is what keeps those paths out of the repo, so it's a named
exception to DOR-5760, now said in a comment. Three `ALLOWED` entries that no longer match anything
are dropped, which only makes the check stricter.

Revert if flow stops keeping owner-held items out of the agent order. Evaluate Dec 30: confirm
`flow order` lists them apart.
