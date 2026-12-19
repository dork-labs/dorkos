---
covers:
  - 'fix(telemetry): status says how many events were never sent, and the registry names real owners (DOR-5655)'
  - 'fix(telemetry): mark the runtime list as exported for its pin test (DOR-5655)'
---

### Changed

- `dorkos telemetry status` now says how many telemetry events failed their check and were never sent, and which ones. The count stays on your computer.
