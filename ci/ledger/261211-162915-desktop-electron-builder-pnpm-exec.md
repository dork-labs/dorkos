---
id: 261211-162915
title: 'Desktop Release: run electron-builder with pnpm exec, not npx'
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.desktop-release.build-windows
  - wf.desktop-release.build-macos
prs: []
hypothesis:
  metric: 'gate.wf.desktop-release.build-windows.failure_rate'
  baseline: 0.133
  baseline_source: 'gh run list --workflow desktop-release.yml, the 15 Desktop Release runs v0.138.0..v0.150.0 (2026-11-19..12-11): build-windows failed in 2 (run 48570525290, the posthog install fixed by 261210-151035; run 48815723870, this one), 13 success'
  target: 0
  after_days: 28
ratchet-release: []
field-changes: []
---

Desktop Release v0.150.0 lost its Windows build twice at "Package Windows installer":
`Cannot find module 'D:\a\dorkos\dorkos\apps\electron-builder\cli.js'`. The workflow did not
change between v0.149.0 and v0.150.0. The runner did: windows-2022 image 20261129.381 →
20261207.389, which moved the cached Node from 24.22.3 to 24.23.0 (`node-version: 24` floats).
The npx bundled with the new Node runs pnpm's `node_modules/.bin/electron-builder` shim with a
path that resolves two folders too high, so it looks for `apps/electron-builder/cli.js`.

What changed: the three package steps (Windows, macOS unsigned, macOS signed) call
`pnpm exec electron-builder` instead of `npx electron-builder`. pnpm resolves the package's own
bin, with no npm in the path. The same Windows job already runs `pnpm exec turbo build` under bash
and passes. macOS is changed too so both platforms take the same path and a later npm on macOS
cannot do the same thing there.

Proof is the re-run of the failed v0.150.0 Windows job after merge: Desktop Release runs only from
main.

Revert if `pnpm exec electron-builder` fails on a runner where `npx electron-builder` passes.
