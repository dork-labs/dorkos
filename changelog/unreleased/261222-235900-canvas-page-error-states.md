---
covers:
  - 'feat(canvas): a room page that can''t show says why in the shared empty state, and "Opening" waits a moment (canvas error states)'
  - 'fix(canvas): say network, not connection, in the unreachable-page copy'
---

### Changed

- When a page on a room's canvas can't show, it now says why in a clear panel, with a Reload button, instead of a single line of text.
- "Opening…" only appears if a page takes a moment to load, so quick pages no longer flash it.
