---
id: 261207-163000
title: a Spaces image is published only from a commit where community-pg passed
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.publish-community.community-pg-green
  - wf.publish-community.build-and-publish
prs: []
hypothesis:
  metric: gate.wf.publish-community.community-pg-green.failure_rate
  baseline: 0
  baseline_source: 'New gate (2026-12-07). Before it, build-and-publish needed only tag-is-on-main, so a v* tag published the Community image whatever community-pg concluded on that commit (publish-community.yml at 4f23477216). It passes on v0.146.0 (2211d924d4, run 47733765969).'
  target: 0.25
  after_days: 30
ratchet-release: []
field-changes: []
---

The space server's Postgres suite (test.yml's `community-pg`), which now holds the route
isolation census, runs after merge on main and in the canary, never on a pull request or in the
merge queue (DOR-5130). Security accepted that on one condition: no Spaces release from a commit
where it has not passed.

A new job, `community-pg-green`, runs before `build-and-publish` on the tag push. It reads the
`test.yml` runs at the tagged commit (`actions: read` only), keeps only a `push` to main or a
`schedule` canary on that exact commit (never a pull request, a queue build or a dispatch: a
bisect dispatch posts on main's head while it tests an older merge), and fails unless one of them
has a `community-pg` job that concluded success. It never waits: when the suite is still running,
the release re-runs the job once it has passed. The decision is `scripts/ci/community-pg-green.jq`,
pinned by `scripts/__tests__/community-pg-release-gate.test.ts`; on v0.146.0's commit it passes.
