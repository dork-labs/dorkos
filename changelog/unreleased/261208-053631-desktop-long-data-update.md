---
covers:
  - 'fix(desktop): a long data update at startup no longer gets the server killed'
---

### Fixed

- The desktop app no longer stops itself while DorkOS starts slowly on a large data folder. Before, a start that took more than about a minute, such as a data update after an upgrade, ended in "DorkOS couldn't start", and the same thing happened at every launch. The app now waits as long as the server keeps working, up to 30 minutes.
