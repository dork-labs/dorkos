---
covers:
  - 'feat(telemetry): desktop main reports its own crashes; per-signature rate limit (DOR-5012)'
---

### Added

- If you turned crash reports on, the Mac and Windows apps now report their own crashes too, not only the server's. They follow the same switch and `DO_NOT_TRACK`, read it before sending anything, and clean each report the same way. The built-in Electron crash reporter stays off. (DOR-5012)

### Changed

- The same crash now sends at most 5 times an hour, so one bug in a loop cannot flood the reports. (DOR-5012)
