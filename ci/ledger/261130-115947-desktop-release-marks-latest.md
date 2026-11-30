---
id: 261130-115947
title: Desktop Release marks its release Latest when it is the newest published vX.Y.Z
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

v0.143.0 (Nov 29) shipped to npm with the desktop build skipped, so its GitHub release was published
by hand without desktop assets and deliberately left not Latest. The desktop app's updater
(electron-updater's GitHub provider) and GitHub's front page follow the Latest release, so desktop
users stayed on 0.141.0 with no update offered. Running Desktop Release afterwards would not have
fixed it: its publish step only runs `gh release edit --draft=false`, a no-op on a release that is
already published, and Latest stays where it was.

The publish job now ends with one step: it lists the published, non-prerelease releases, takes the
highest strict vX.Y.Z, and marks the run's tag Latest only when it is that one. A re-run for an older
tag never takes Latest from a newer release. No gate is added and no required check changes: hygiene.

Baseline: after a Desktop Release run, Latest names the run's tag only when GitHub moved it on the
draft-to-published flip; v0.143.0 needed a hand `gh release edit --latest`.
Target: after every Desktop Release run for the newest tag, `repos/:repo/releases/latest` names
that tag with no hand step.
Evaluate: at the next release's Desktop Release run (0.144.0).

Revert if the step marks an older release Latest, or fails a run whose installers were attached
(the step runs after the attach and publish, so a failure here leaves the release published).
