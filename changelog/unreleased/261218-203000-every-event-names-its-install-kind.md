---
covers:
  - 'feat(telemetry): every app event names its operating system and install kind (DOR-5730)'
---

### Changed

- When you share usage data, server crash reports or AI run summaries, each event now also says which operating system you use (Mac, Linux, Windows or other) and how you installed DorkOS (the Mac or Windows app, npm, Homebrew, Docker or other). Both come from fixed lists, never free text, and nothing else is added. The exact fields are on dorkos.ai/telemetry. (DOR-5730)
