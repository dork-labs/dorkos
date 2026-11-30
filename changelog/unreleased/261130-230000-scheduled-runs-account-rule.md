---
covers:
  - 'feat(runs): a scheduled run whose account is out starts on another, or waits for one'
---

### Changed

- A scheduled task that starts a new chat on an account that is out of usage, signed out, or nearly out now starts on another of your accounts with room, and its run history says which and why. When none has room, it waits until one does instead of failing. A task set to run only on its own account still stops with a line that says so.
