---
covers:
  - 'feat(telemetry): desktop-app and CLI crash reports name the install kind (DOR-5731)'
---

### Changed

- If you turned on crash reports, a crash in the Mac or Windows app itself, or in a `dorkos` command, now also says which operating system you use and how you installed DorkOS, the same two facts server crash reports already send. Both come from fixed lists, and nothing else is added. (DOR-5731)
