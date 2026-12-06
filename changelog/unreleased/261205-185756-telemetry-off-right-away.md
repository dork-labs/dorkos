---
covers:
  - 'fix(telemetry): consent is re-checked before every send, and agents see the effective telemetry flags (DOR-4406)'
---

### Fixed

- Turning telemetry off now takes effect right away, without a restart. The daily check-in, install counts, crash reports and AI run summaries used to keep sending until DorkOS restarted. (DOR-4406)
- Agents that read your settings now see which telemetry choices are really on, including when `DO_NOT_TRACK` turns them all off. (DOR-4406)
