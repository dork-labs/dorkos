---
id: 261212-114311
title: The import rule names the untrusted fence as a port (DOR-3563, O7b)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

Step O7b of `specs/one-wake-and-watchers` has the wake store (`services/runs/wakes/`) fence a watcher's words once, at fire, with `fenceUntrustedBlock` (§6.3). The baseline held no `runs -> core/untrusted-text` pair, and pairs are never added by hand. `core/untrusted-text/untrusted-fence.ts` is the one fence every outsider's words get (rooms, mini apps, the session's context blocks, now watchers), and it is a true leaf: it imports only `@dorkos/shared` and `node:crypto`. It joins `PORTS` in `apps/server/eslint-rules/import-boundary.js`, read by the architect (OK on 2026-12-12), with a note that it must stay a leaf. The rule already refuses a value import from a port into another domain, and the checker fails one.

Imports into it no longer count, so the pairs it alone made left the baseline through `pnpm check:import-boundary -- --update` (canvas, conversations, extensions, heartbeats, memory, rooms, runtimes and todos into `core/untrusted-text`). Nothing else in the baseline moved. The file stays on Security's path list, unchanged.

Hypothesis: only which imports the rule counts changes, by those of this one file. No job, trigger, timing or required check moves, so no metric should. Revert, by removing the entry and the wake store's import, if the fence ever needs to import a domain.
