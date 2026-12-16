---
covers:
  - 'fix(connectors): a sign-in finished in the browser shows up after "Back to DorkOS" (DOR-5708)'
---

### Fixed

- Connecting an app through your DorkOS account and coming back with "Back to DorkOS" no longer loses the account. DorkOS now checks every sign-in still waiting, so the account appears on Connections within seconds, even if you never reopen the sign-in window (DOR-5708).
