---
covers:
  - 'feat(telemetry): sampled AI traces for PostHog AI, only with AI run data on (DOR-5005)'
---

### Added

- With AI run summaries turned on, about one agent turn in ten, and every turn that fails, also sends an outline of the turn. It holds how long the turn took, whether it failed, and the kind of each tool it used (such as read or shell) with how long it took. Never a tool name, what it was given, or what it returned. At most 50 a day (DOR-5005)
