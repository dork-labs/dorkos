---
covers:
  - "feat(runs): a run's own stream at GET /api/runs/:runId/events (DOR-5321)"
---

### Added

- A program that sent a message can now watch its run as it happens, at `GET /api/runs/{runId}/events`. The stream gives the run's status, the agent's reply as it is written, a note when an action waits for you, and how the run ended. It never shows tool calls or thinking. If the connection drops, it picks up where it left off.
