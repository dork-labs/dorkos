---
id: 261226-133000
title: The PM GO label counts a tool change from the capability census, not from server source
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.queue-pm-go-label.pm-go-label
prs: []
ratchet-release: []
field-changes: []
---

DOR-5741. The `capability-id-tier` case (ledger 261223-200627) counted any `id:` or `tier:` line added or
removed in server source, so a capability moved between files, or one no agent can call, also got the
`pm-go-needed` label. It now reads the changed rows of `capability-pin-census.json`, which a server test
holds equal to the registry. A tool counts when it is added, removed or changes tier while an MCP server
lists it, or when it joins or leaves the list (`mcp=-` to a name, or back). A change to its area, audience
or which servers list it does not count. No patch, or a row that cannot be read, counts.

The case still does not apply when an agent instruction file changes in the same PR. The exclusion of
`named-actions.ts` (ledger 261225-130000) is gone: server source is no longer read. The privacy, roadmap
and pricing cases are unchanged.

The PM dropped the planned release gate for its GO (Dec 26), so the label stays a note that decides nothing
about a release. `contributing/ci.md` now says which PRs the PM reads before they are opened.

Pinned in `scripts/test-pm-go-paths.sh`. Evaluate Jan 9: no `pm-go-needed` label caused by a capability
change that leaves the tools agents can call, and their tiers, as they were.
