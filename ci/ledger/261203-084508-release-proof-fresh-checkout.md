---
id: 261203-084508
title: Load the release proof from a fresh checkout
kind: hygiene
status: proposed
actor: agent
gates: []
prs: []
ratchet-release: []
field-changes: []
---

DOR-5525. The release CLI loads its proof before building the package it ships.
The hosted release build also runs the trusted source checkout without
installing its dependencies. Read the existing repository pin from that same
checkout and include it in the check for uncommitted proof inputs.

A source-only fixture imports the release CLI under Node before install or
build. The ship-proof fixture checks that the input stays covered by the
cleanliness check. Revert if a source-only checkout cannot load the release
proof or if the repository named by the proof changes.
