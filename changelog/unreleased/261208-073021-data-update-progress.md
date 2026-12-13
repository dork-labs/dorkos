---
covers:
  - 'feat(server): show progress while DorkOS updates its data'
  - 'feat(desktop): show a progress window while DorkOS updates its data'
  - 'fix(desktop): an update that runs without its worker is no longer killed at 60 s, and the CLI prints its address once listening (DOR-5688)'
  - 'fix(desktop): an aborted first load no longer closes the update window early (DOR-5688)'
  - 'fix(desktop): a long data update at startup no longer gets the server killed'
  - 'refactor(db): the pre-update backup is made exactly as on main; reuse moves to its own PR (DOR-5688)'
  - "feat(desktop): the update window shows the designer's four named steps (DOR-5688)"
  - 'feat(desktop): a failed update names its migration in Copy details and the CLI (DOR-5688)'
  - 'feat(desktop): the window opens on any slow start, and failures after the update say so (DOR-5688)'
  - 'fix(desktop): a step named like the window title shows only the time (DOR-5688)'
  - 'fix(desktop): a failure before 800 ms stays on screen with Try again (DOR-5688)'
  - 'feat(desktop): a plain start shows no clock until 5 s, and the window never just flashes (DOR-5688)'
---

### Added

- See progress while DorkOS updates your data after an upgrade. The first start after an update can take a few minutes on a large data folder. The desktop app now shows which step it is on and how long it has been running, and `dorkos` in a terminal prints a line for each step.
- The desktop app now shows a small "Starting DorkOS" window whenever starting takes more than a moment, so a slow start no longer looks frozen.
- In a terminal, `dorkos` now prints its address only once DorkOS is ready to open.

### Changed

- Quitting during that update is safe. Nothing is lost, and the update starts over at the next start.
- DorkOS now checks for free disk space before it updates your data. If there is not enough, it changes nothing and tells you how much to free up.
