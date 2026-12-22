---
id: 261205-223605
title: The three release workflows stamp their official builds (DOR-4999)
kind: hygiene
status: active
actor: agent
gates:
  - wf.release-publish.prepare
  - wf.desktop-release.build-macos
  - wf.desktop-release.build-windows
  - wf.publish-docker.build-and-push
prs: []
ratchet-release: []
field-changes: []
---

ADR 261122-133041 makes the per-build telemetry default depend on an
official-release stamp agreeing with the install kind. Each release workflow
now writes its own stamp, `dist/build-stamps/<channel>.json`
(`packages/cli/scripts/build-stamp.ts`):

- `release-publish.yml` `prepare`: main's `release-cli.ts` writes the npm stamp
  into the CLI's built `dist/` before the pack, in the release-branch build
  only, and the collect step refuses a `dorkos.tgz` without it. A release that
  forgot its stamp would otherwise ship a build that never sends by default,
  and nobody would notice.
- `desktop-release.yml` `build-macos` and `build-windows`: a new step writes
  the desktop stamp into `apps/desktop/dist/` before electron-builder, only for
  a tagged, signed, non-rehearsal run (the runs `publish` ships). A tag cut
  before the writer existed skips the step and ships unstamped.
- `publish-docker.yml` `build-and-push`: passes `DORKOS_BUILD_STAMP=docker`, and
  the Dockerfile's `runtime` stage writes the Docker stamp. Its default writes
  nothing, and the hub job does not pass it.

The security path pattern, in all three homes, now covers the consent
helpers, `lib/distribution/` and the stamp writer, so a change to who gets
the default is a security path.

The default the stamp feeds is off behind `CHANNEL_DEFAULTS_ACTIVE` until
Security accepts the ADR, so no release behaves differently yet. No required
check, deadline, shard, retry or coverage rule changes; each job gains one
small file write or one `tar | jq` check. `scripts/__tests__/build-stamp.test.ts`
pins which workflow writes which stamp. Revert by reverting the PR.

Retired gate ids dropped 2026-12-19 (ledger 261219-225240): wf.security-gate.security-gate; the label-era workflow is gone, its change lives on in the release workflows it names and .github/scripts/fixtures/ (the Security path lists).
