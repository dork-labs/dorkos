---
covers:
  - "fix(shell-guard): read env's own options, so env A=1 git -C DIR status runs"
---

### Fixed

- Commands like `env A=1 git -C <dir> status` are no longer refused by mistake.
