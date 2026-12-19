---
covers:
  - 'feat(telemetry): usage data gets its own anonymous id (DOR-5010)'
  - 'fix(telemetry): forget service logs through the shared logger (DOR-5010)'
  - 'fix(telemetry): clear the CI gates for the separate usage-data id (DOR-5010)'
---

### Changed

- Shared usage data now uses its own random id, kept apart from the id that names this computer's agents and connections. When you update, it starts as a copy of the old one, so nothing you already shared changes. Your agents, connections and activity log keep their ids. (DOR-5010)
