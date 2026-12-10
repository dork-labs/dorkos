---
id: 261210-151035
title: 'Desktop Release: Windows install under bash, attach skips incomplete Windows files'
kind: incident-fix
status: proposed
actor: agent
gates:
  - wf.desktop-release.build-windows
  - wf.desktop-release.publish
prs: []
hypothesis:
  metric: 'gate.wf.desktop-release.build-windows.failure_rate'
  baseline: 0.083
  baseline_source: 'gh api runs/<id>/attempts/1/jobs for the 12 Desktop Release runs v0.138.0..v0.148.0 (2026-11-19..12-10): build-windows failed once (v0.148.0, run 48570525290), 11 success'
  target: 0
  after_days: 28
ratchet-release: []
field-changes: []
---

Desktop Release v0.148.0 lost its Windows build twice in a row. `pnpm install` on the Windows
runner failed in `@posthog/cli` 0.18.12's postinstall (bumped from 0.18.7 after v0.147.0). That
postinstall unzips with Windows PowerShell 5.1 (`powershell.exe … Expand-Archive`). The step ran
under the job's default shell, pwsh 7, so the child inherited pwsh's `PSModulePath`, loaded pwsh's
Archive module and failed: `Cannot find an overload for "ExtractToDirectory" and the argument
count: "3"`. harness-windows runs the same install under bash and passes.

What changed:

1. build-windows installs under bash with `PSModulePath` unset, so Windows PowerShell loads its own
   modules.
2. publish's attach step no longer fails when Windows files are missing. It passed a literal
   `win/latest.yml` that `nullglob` keeps, and `gh release upload` then failed the whole step, so
   the release was never published or marked Latest. Windows files are now attached only as a
   complete set (an `.exe` and `latest.yml`); otherwise it warns or says the release is macOS-only.
   macOS stays strict: that build gates the release.

Revert if a Windows install under bash breaks a later build step, or if the attach step ever
publishes a release with a partial Windows set.
