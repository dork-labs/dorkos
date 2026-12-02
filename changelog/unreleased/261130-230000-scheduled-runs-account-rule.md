---
covers:
  - 'refactor(shared): one pure rule for which account a turn runs on'
  - 'feat(runs): a scheduled run whose account is out starts on another, or waits for one'
  - 'feat(tasks): a scheduled run waits for an account no longer than its next run or the reset'
---

### Changed

- A scheduled task that starts a new chat on an account that is out of usage, signed out, or nearly out now starts on another of your accounts with room, and its run history says which and why. When none has room, it waits for one instead of failing: until the account resets, or a day at most, and never past the task's next run. A run that never found room shows as skipped in the task's history. A task set to run only on its own account still stops with a line that says so.
