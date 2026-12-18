---
id: 261211-201916
title: A daily dry run packages the Windows app the way Desktop Release does, unsigned
kind: experiment
status: proposed
actor: agent
gates:
  - wf.desktop-windows-package-dry-run.package
  - wf.desktop-windows-package-dry-run.alert
prs: []
hypothesis:
  metric: tracked.windows-packaging-release-day-breaks
  baseline: 2
  baseline_source: 'Dec 4-11 2026: two Windows packaging breaks found only by the release. v0.148.0 (build-windows, run 48570525290: @posthog/cli postinstall under pwsh; fixed by #5496) and v0.150.0 (Desktop Release run 48815723870, build-windows: windows-2022 image 20261207 moved Node 24.22.3 to 24.23.0 and broke the npx shim, "Cannot find module ...\apps\electron-builder\cli.js"; fixed by #5532).'
  target: 0
  after_days: 30
ratchet-release: []
field-changes: []
---

## What changed

Windows packaging broke twice in one week and both breaks were found on release day, by the
release itself. The PM chose not to pin Node on the Windows runner (Dec 11), so the runner image can
change under the release at any time. The guard is a run that hits the same breaks first.

`.github/workflows/windows-package-dry-run.yml` runs `desktop-release.yml`'s build-windows steps, in
order and with the same commands, shells and env, on the same `windows-2022` label: checkout, pnpm,
Node 24, the bash install with `PSModulePath` unset, the turbo desktop build, the native rebuild, the
pinned icons toolset, `electron-builder --win --x64 --publish never`, and the silent-install check
of the installer. It skips tag-is-on-main and the checkout confirmation (no tag), the build stamp
(release runs only), the artifact upload and publish. It names no environment and reads no secret;
the only token is the job's read-only `GITHUB_TOKEN`, which build-windows also passes.

It runs daily at 03:23 UTC (about four hours before the 07:15 daily release), on a push to main that
changes a packaging input (the desktop builder config, manifest and scripts, the lockfile,
`desktop-release.yml`, itself), and by hand.

On main, a red run opens one "Windows packaging dry run is red" issue (label `ci-alert`) or comments
on the open one, and the next green run closes it. `main-red-alarm.sh` leaves this workflow out of
its scheduled-workflow sweep (`SELF_ALERTING`), so a red stretch never gets a second issue there.

## How it is read

By hand at the evaluation date: count Desktop Release runs whose build-windows failed while no
dry-run issue was already open for the same cause. Each dry-run issue opened in the window is a
break found before release day.

Revert if it runs red for a reason build-windows never hits (a drift between the two files), or if
it costs a queue of Windows runners other workflows wait on.
