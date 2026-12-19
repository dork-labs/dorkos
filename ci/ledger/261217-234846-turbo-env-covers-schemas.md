---
id: 261217-234846
title: turbo.json passes through the server's runtime settings, and a test keeps it in step with the env schemas
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5717. turbo runs in strict env mode, so a variable `turbo.json` doesn't list
never reaches `pnpm dev`, a test run or a build. 19 runtime settings the server
reads (DORKOS_HOST, the rate limits, the cloud and publish addresses, ...) were
missing; they join `globalPassThroughEnv`. That list is pass-through, so it
changes no task's inputs; the global hash may move once, and the client, site,
CLI and desktop test tasks now list `turbo.json` as an input (their new
turbo-env tests read it), so those miss the cache once. No gate's steady-state
timing should change: hygiene, not an experiment.

A `turbo-env.test.ts` per app now fails on a new schema name that is neither
listed nor excused with a reason. Spend switches stay out (the paid-provider
guard still passes), and none of the new names is a credential.

Revert a name if it turns out to change a test's behaviour on a machine that
sets it in the shell; excuse it in that app's test instead.
