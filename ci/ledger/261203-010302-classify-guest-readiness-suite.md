---
id: 261203-010302
title: Classify the Guest readiness suite as hermetic (DOR-4391)
kind: hygiene
status: proposed
actor: agent
gates: []
prs: [5063]
ratchet-release: []
field-changes: []
---

The guest readiness suite uses Node built-ins, an owned loopback fixture, and
the readiness helper under `scripts/`. The harness already discovers it by
glob. Add it to the hermetic list so the suite census passes.

The two Vitest projects should collect the same files as before. If the suite
later reads repository files outside the harness scope, move it to the
repo-wide list.
