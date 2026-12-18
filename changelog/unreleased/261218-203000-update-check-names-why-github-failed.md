---
covers:
  - 'fix(marketplace): the update check says why GitHub failed, not just "couldn''t reach"'
---

### Fixed

- When checking for package updates fails, the note now says why: the site is down or busy, it is limiting this computer, it refused the connection, it didn't answer in time, or this computer is offline. Before, these said only "couldn't reach github.com" or showed git's raw error.
