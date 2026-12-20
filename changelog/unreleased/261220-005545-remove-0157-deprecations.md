---
covers:
  - 'chore: remove the APIs deprecated for removal in 0.157'
  - 'fix: keep select heights and drop the last endpoint hash mentions'
---

### Removed

- The HTTP API no longer sends two old fields: a chat's `trackerItem` (read `trackerItems`, which lists the same item) and a registered endpoint's `hash` (it always matched `subject`). Both were marked for removal in this version.
