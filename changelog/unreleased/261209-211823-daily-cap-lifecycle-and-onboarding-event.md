---
covers:
  - 'feat(telemetry): daily cap, lifecycle and onboarding events (DOR-5002)'
---

### Changed

- If you share anonymous usage data, DorkOS now also notes when it updates, which setup steps you finish, when it restarts, and where you turned sharing on. Turning sharing off sends nothing. It sends at most 60 of these a day, and never anything you wrote. The full list is on dorkos.ai/telemetry.
