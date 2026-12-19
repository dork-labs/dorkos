---
covers:
  - 'fix(telemetry): the daily snapshot counts what is in use, and a dropped one is tried again (DOR-5695)'
---

### Fixed

- If you share usage data, the daily setup summary now counts only schedules that would run, and counts packages installed for one agent too. A summary dropped before sending is now tried again the same day.
