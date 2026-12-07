---
covers:
  - 'fix(telemetry): close the smaller telemetry gaps from the M0.5 reviews (DOR-5052)'
---

### Fixed

- The Mac and Windows apps stop checking GitHub for updates on their own when `DORKOS_UPDATE_CHECK_DISABLED=1`, `DO_NOT_TRACK=1` or `DORKOS_TELEMETRY_DISABLED=1` is set, including in your shell profile on the Mac. Check for Updates in the app menu still works (DOR-5052)
- When telemetry is turned off, a DorkOS terminal now also gets `DISABLE_TELEMETRY=1` and `DISABLE_ERROR_REPORTING=1`, so `claude` run there by hand sends nothing, the same as the agents DorkOS starts (DOR-5052)
- The Mac app reads your shell profile's settings one variable at a time, so a setting whose value spans several lines can no longer be mistaken for another one (DOR-5052)
- An install that fails before DorkOS finds the package now reports its type as unknown instead of plugin (DOR-5052)
- The "See what's sent" and "Full contract" links on the first-run usage data card are easier to tap (DOR-5052)
