---
id: 261128-193544
title: Security's path list covers child environments, the project dotenv allow list and per-frame event rights
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

#4613 (the events stream's person bar) and #4617 (DOR-5481) moved decisions
into files outside Security's path list:

- `packages/shared/src/child-environment.ts` and `project-environment.ts`,
  `runtimes/shared/runtime-environment(-config).ts`: which environment each
  child process and agent runtime gets.
- `packages/cli/src/lib/project-env.ts` and `packages/cli/src/env.ts`: what
  the project dotenv file may set.
- `lib/event-stream/global-event-frames.ts` and
  `session/catalog/session-list-broadcaster.ts`: which reader gets which frame.
- `core/agent-templates/template-downloader.ts` and
  `core/credential-provider.ts`: where a GitHub token goes.
- The censuses that pin these: `child-env-census`, `child-env-scan.ts`,
  `git-token-kinds`, `person-bar-census`, `project-env-census`,
  `runtime-launch-census`. An exemption added there now reaches Security.

The same entries are in the workflow, the fixture and Policy.swift, with a
parity row and a look-alike for each.
