---
id: 261203-061452
title: Select the stock Windows Vitest proof when its fixtures change
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.check-windows-custody-witness.stock-vitest
prs: []
ratchet-release: []
field-changes: []
---

DOR-4500 draft #5088 changed only the stock Vitest driver and its observer
control at `76d7dae31b8a`. Applying `run:windows-vitest-custody` produced no
Windows custody witness run for that head. The advisory Windows harness ran
its own suites. Neither changed file matched this workflow's path filter.

The witness launcher calls `run-windows-vitest-proof.mjs`, which loads the
Windows-only owner observer and selects `vitest-project.test.ts` through the
stock root and direct server entry points. The selected test uses the Windows
proof setup and owner fixture. Include those exact files and the observer's
focused control in the filter so edits to this proof can select its own run.

A matching same-repository draft into `main` still needs the explicit label
application. The existing job selection, permissions, runner matrix and merge
checks stay as configured. The next eligible label event must produce the
stock Vitest job at the reviewed head. Revisit the filter if that run is absent
or an unrelated fixture-only change becomes eligible.
