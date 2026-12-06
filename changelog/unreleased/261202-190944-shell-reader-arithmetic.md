---
covers:
  - 'fix(shell): the shell reader reads arithmetic the way bash does'
---

### Fixed

- The shell command check reads arithmetic the way bash does. A quoted `))` no longer ends `$((…))` or `((…))` early, a command inside arithmetic is read as a command, and old-style `$[…]` is read as arithmetic.
- A redirect to a wildcard that matches nothing now names the file bash creates, and a file name built with `$[…]` counts as worked out by the shell.
