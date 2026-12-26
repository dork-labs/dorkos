---
id: 261226-125831
title: The config migration gate lets a PR take back a setting no release has shipped
kind: hygiene
status: proposed
actor: agent
gates: [wf.typecheck.typecheck, wf.typecheck.policy]
prs: []
ratchet-release: []
field-changes: []
---

On Dec 26 2026 #6305 turned `main` red at 10:01Z. Auto-revert opened #6319 at 10:52Z, and it could never
merge: #6305 had added the `avatars` config section, so its revert removes one, and the config migration
gate (261125-025648) fails a removal that brings no migration and no reason in `no-migration.json`. The
revert cannot carry a reason, because `scripts/ci/exact-revert-check.sh` (261209-180000) lets it through
only with nothing added. So no PR that adds a setting could be taken out automatically.

`check-config-migration.ts` now needs neither for a removal or a retype that puts the path, and everything
under it, back to exactly what the last release has. Nobody was shipped the value it takes away. The last
release is the newest `v*` tag on origin plus any newer `release/v*` branch, because a release is cut some
time before it is tagged (v0.164.0 was in that state while this was written). A key that a build of `main`
left in a file is kept and ignored (DOR-1221).

Unchanged: an addition, a removal of anything a release has, and a waiver that matches nothing are judged as
before. The releases are read only when a removal or retype is not covered, so a normal PR makes no extra
network call. If they cannot be read, the finding stands.

Not covered: a revert that takes out a merged `CONFIG_MIGRATIONS` key. The append-only test refuses that on
its own.

Pinned in `scripts/config-migration/__tests__`. Too rare to set a rate target. Evaluate on the next
auto-revert of a PR that changed the config's shape: it should pass this gate with nobody's help. Revert if
a removal of something a release has passes with no migration and no reason.
