---
covers:
  - 'fix(telemetry): write the linked marker when the link finishes (DOR-5745)'
---

### Fixed

- Usage data joins your DorkOS account only once linking this computer finishes. A link you start and don't finish leaves it anonymous. (DOR-5745)
- When telemetry is turned off for this computer (for example with `DO_NOT_TRACK`), Settings › Privacy & data says so in one line at the top, and every sharing switch shows off and locked. Your choices come back when it's turned back on. (DOR-5745)
- In Settings › Privacy & data, "Link usage data to your account" now sits indented under feature-usage events, the switch it depends on. (DOR-5745)
