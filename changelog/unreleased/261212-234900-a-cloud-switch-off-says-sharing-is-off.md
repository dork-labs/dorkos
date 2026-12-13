---
covers:
  - 'fix(publishing): when DorkOS Publish switches sharing off, the app says sharing is off'
  - 'fix(publishing): a Cloud sharing switch-off gets its own detail, and its 501 is no longer read as an outage'
  - 'fix(publishing): keep sharingOffInPublish module-private (knip ratchet)'
---

### Fixed

- If DorkOS Publish turns sharing off, sharing a page now says "Sharing pages is off." instead of saying DorkOS Publish didn't answer. You can still unshare or take down a page.
