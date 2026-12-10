---
covers:
  - 'feat(telemetry): agent_turn_completed usage event on every runtime (DOR-5004)'
---

### Changed

- Shared usage data now also counts each agent turn, in rough ranges: how it ended, how long it took, what it cost and which kinds of tool it used. Never what anyone wrote, the model's exact name or a tool's name. At most 100 a day.
