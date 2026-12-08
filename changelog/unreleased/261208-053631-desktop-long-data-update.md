---
covers:
  - 'fix(desktop): a long data update at startup no longer gets the server killed'
  - 'feat(desktop): show a progress window while DorkOS updates its data'
---

### Fixed

- The desktop app no longer stops itself while it updates a large data folder after an upgrade. Before, an update that took more than about a minute ended in "DorkOS couldn't start", and the same thing happened at every launch. The app now waits for the update to finish, up to 30 minutes.
