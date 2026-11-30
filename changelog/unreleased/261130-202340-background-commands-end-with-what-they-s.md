---
covers:
  - 'fix(codex): background commands end with what they started, on every ending (DOR-3844)'
  - "fix(codex): the process walk's pgrep and ps get their environment from childEnvironment (DOR-3844)"
  - "feat(runtimes): stop all of a chat's background work, on the computer side (DOR-3844)"
---

### Fixed

- When you stop a Codex agent's background command, pause the chat or quit DorkOS, the processes that command started now stop too (DOR-3844)
