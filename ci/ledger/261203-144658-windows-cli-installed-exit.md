---
id: 261203-144658
title: Observe the installed Windows CLI on both native architectures
kind: hygiene
status: proposed
actor: agent
gates:
  - wf.check-windows-custody-witness.cli-pack
  - wf.check-windows-custody-witness.cli-exit
  - wf.check-windows-custody-witness.desktop-x64
prs: []
ratchet-release: []
field-changes: []
---

DOR-5259 needs evidence that a managed child exits with the installed CLI.
After reviewing a same-repository draft, apply `run:windows-cli-exit` to
check that head. The x64 job packs both Windows owners once. Each native
runner verifies the tarball and installed entries, requests an inert model
menu and observes the same process handles through parent exit. Desktop
keeps its separate utility process check. A missing native tool fails setup.
Both matrix runners apply the standard 24-hour cutoff to registry dependencies
when installing the verified local tarball (DOR-5609).

NuGet initializes Windows machine settings under Program Files before using the
explicit restore config. The fixture puts that path, its application data and
the package cache under its temporary build directory. The restore config
provides no package sources.

The package is retained for one day. Results contain hashes and exit codes.
The local request counter covers configured backend endpoints only. This
does not qualify any provider, release or other platform. Revert if a job
runs unrequested or accepts incomplete cleanup. Required checks stay unchanged.
