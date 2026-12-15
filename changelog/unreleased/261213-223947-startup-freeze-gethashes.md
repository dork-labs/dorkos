---
covers:
  - 'fix(cli): dorkos no longer freezes at startup on a crypto lock, and a hung start retries'
  - "fix(cli): the startup retry takes its environment from childEnvironment('self-restart')"
---

### Fixed

- DorkOS (the `dorkos` command and the Mac app) no longer freezes at startup with no output. About 1 start in 17 on Node 22 could hang forever on a lock inside Node's crypto code.
- If loading DorkOS ever takes more than a minute, `dorkos` now writes an error to the terminal and its log, and starts again once.
