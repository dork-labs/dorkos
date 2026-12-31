---
covers:
  - 'fix(telemetry): only a person can turn sharing on from the command line'
---

### Fixed

- Only a person can turn sharing on with `dorkos telemetry enable`. An agent that runs it is refused, and can still turn sharing off or check its status.
- `dorkos telemetry enable` and `dorkos telemetry disable` now leave a record in your audit log and Activity.
