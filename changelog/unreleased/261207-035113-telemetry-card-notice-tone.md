---
covers:
  - 'fix(telemetry): the first-run card and Privacy & Data follow the design review (DOR-4999)'
---

### Fixed

- The first-run usage data card gives "Don't share" and "Share anonymously" the same look, so neither answer is pushed. If saving your choice fails, the "Try again" line reads as a calm notice, not a red error (DOR-4999)
- Settings → Privacy & Data shows a "See what's sent" sample under each of its five switches, crash reports and AI run data included. Each sample opens to its full height, with no scrolling inside it (DOR-4999)
- The app, the `dorkos telemetry` command, the first-run terminal notice and the telemetry pages call the once-a-day message the "daily ping" instead of the "heartbeat" (DOR-4999)
