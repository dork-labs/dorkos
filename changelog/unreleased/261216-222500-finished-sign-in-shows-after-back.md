---
covers:
  - 'fix(connectors): a sign-in finished in the browser shows up after "Back to DorkOS" (DOR-5708)'
  - 'fix(connectors): check only managed sign-ins, and read Connections again after the check'
---

### Fixed

- Connecting an app through your DorkOS account and coming back with "Back to DorkOS" no longer loses the account. DorkOS now checks sign-ins that are still waiting, so the account appears on Connections when you come back, without reopening the sign-in window (DOR-5708).
