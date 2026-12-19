---
covers:
  - 'fix(telemetry): the daily ping and install counts send ranges, and AI run summaries name only known models (DOR-5655)'
  - 'fix(telemetry): the site schema stands alone for drizzle-kit, and no new shared export keys (DOR-5655)'
  - 'fix(telemetry): other reads as a value on /telemetry (DOR-5655)'
  - 'fix(telemetry): keep two model-id constants private and mark the stored duration ranges internal (DOR-5655)'
---

### Changed

- The daily ping now sends rough ranges for your agents, tasks and chat connections, like `2-5`, instead of exact numbers. Marketplace install counts send how long an install took as a range too.
- AI run summaries, which you turn on yourself, name the model only when it is a known public model. Any other model is sent as `other`.
