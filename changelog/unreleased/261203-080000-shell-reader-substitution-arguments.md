---
covers:
  - 'fix(shell): the shell reader keeps a command whole around a $(…) argument'
---

### Fixed

- The shell command check reads a command whole when one of its arguments is `$(…)`, backticks or `<(…)`, and reads `2>` as a redirect of its own.
