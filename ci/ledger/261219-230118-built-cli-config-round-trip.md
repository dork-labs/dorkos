---
id: 261219-230118
title: credential-free-build runs the built CLI's config round-trip and import check
kind: incident-fix
status: active
actor: agent
gates:
  - wf.credential-free-build.credential-free-build
prs: []
hypothesis:
  metric: 'gate.wf.credential-free-build.credential-free-build.duration_p50@pull_request'
  slo: main-green
  baseline: 16
  baseline_source: 'gh run list, the last 20 successful pull_request runs of credential-free-build.yml on 2026-12-19: run wall time p50 about 16 minutes (3 to 22).'
  target: 16.5
  after_days: 14
ratchet-release: []
field-changes: []
---

DOR-5735: from npm 0.150.0 to 0.157.0, `dorkos config set` failed for every key with
`Dynamic require of "http" is not supported`, exited 1 and saved nothing. The CLI is an ES
bundle that inlines CommonJS packages, and it had no real `require` for them. Unit tests run
the source, never the bundle, so no gate saw it.

One new step in the required `credential-free-build` job, after the boot probe and through
the same scrub: `node scripts/cli-bundle-smoke.mjs`. On the CLI the job has just built, in a
throwaway `DORK_HOME`, it runs:

- `config set logging.level debug`, then `config get logging.level`, which must read `debug`;
- `--version` with `crypto.getHashes()` traced (`scripts/lib/gethashes-trace.mjs`), which
  must make no call. An ES import of `node:http` makes Node call it while loading, the call
  behind the startup freeze (item 66; Batch 50's "node:http still calls getHashes").

The two fixes it checks pull against each other, so one script checks both. It checks the
call at load only. Two calls remain later, both through external libraries, and both are
follow-ups: `config set` makes one while it runs (npm undici's cookies module reads
`globalThis.Headers` through `@slack/bolt`), and the server makes one before it listens
(`@composio/core` imports `node:http` itself). Run against
`origin/main` 1b55f0957c's build it fails all three; against this branch's build it passes.
It took 1.3 s locally, hence the half-minute target on the job's median.

`scripts/__tests__/credential-free-workflow.test.ts` counts this job's `run:` steps (now 10)
and pins this step, like the boot probe, to run with no `if:`.
