---
covers:
  - 'fix(codex): shorten the protected-files list on a Mac'
---

### Fixed

- Codex can run commands again right after DorkOS opens in large setups on a Mac.
- If Codex takes too long to start, DorkOS now stops what it left running and waits a little before it tries again.
- If Codex can't start because its list of protected files is too long, the chat now says so right away.
- Files with unusual characters in their names no longer stop Codex from running commands on a Mac.
