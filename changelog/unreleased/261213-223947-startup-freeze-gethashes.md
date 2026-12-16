---
covers:
  - 'fix(cli): dorkos no longer freezes at startup on a crypto lock, and a hung start retries'
  - "fix(cli): the startup retry takes its environment from childEnvironment('self-restart')"
---

### Fixed

- If the `dorkos` command gets stuck while starting, it now recovers by itself within about a minute: it writes an error to the terminal and its log, and starts again once. One known cause of the hang (about 1 start in 17 on Node 22, a lock in Node's crypto code) is removed for both `dorkos` and the Mac app.
