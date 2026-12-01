---
id: 261130-232800
title: Release environments no longer need a reviewer
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

On 2026-11-30 at 23:26Z Dorian asked for the required-reviewer rule to come off the
`release` and `release-mirrors` environments, so the desktop, Docker Hub and Homebrew
steps of a release no longer wait for a person. Both still deploy only `main`, and
admins still cannot bypass them. `npm-release` keeps its reviewer.

This entry records that settings change. `ci/config.yaml` now lists no reviewers for
the two environments, so the collector's daily secret-environment check matches the
live settings instead of going red. The comments in the three workflows and the
release command are updated to match.

Revert if a release secret is used from a run nobody meant to start: put the reviewer
back on the environment and in `ci/config.yaml` together.
