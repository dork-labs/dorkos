---
covers:
  - 'fix(telemetry): agent_created counts only agents made new, not marketplace installs (DOR-5723)'
---

### Fixed

- If you share usage data, installing an agent from the marketplace no longer also counts as making a new agent. DorkOS now sends one fewer event when you first install an agent.
