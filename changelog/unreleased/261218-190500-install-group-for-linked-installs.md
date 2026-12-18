---
covers:
  - 'feat(telemetry): linked installs name their install group (DOR-5009)'
  - 'fix(telemetry): keep the install-group module internal to @dorkos/shared (DOR-5009)'
  - 'fix(telemetry): keep InstallGroupsSchema private (DOR-5009)'
---

### Changed

- A computer linked to your DorkOS account, with usage sharing on, now names itself as an install group on its usage events, using the same random install id. When you first link, and again only when one of these changes (at most once a day), it also sends a short description of that install: the system, the processor kind, the DorkOS version, how DorkOS was installed and which runtimes are on. It never sends a space, team or account id. Unlinked computers send neither. The exact fields are on dorkos.ai/telemetry. (DOR-5009)
