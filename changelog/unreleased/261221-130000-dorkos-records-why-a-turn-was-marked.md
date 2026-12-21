---
covers:
  - 'feat(audit): DorkOS records why a turn was marked'
  - "fix(audit): the lead's four fixes to the mark record"
  - "feat(audit): DorkOS records what a turn's mark cost"
---

### Added

- The audit log now says why a turn was marked as having read words DorkOS can't vouch for: which app, web page, command, folder or message it read, or how the turn started. One line per reason per turn, never the words themselves. Nothing about when DorkOS asks changes.
