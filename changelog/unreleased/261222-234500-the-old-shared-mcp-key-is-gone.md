---
covers:
  - 'fix(auth): remove the shared MCP key from before sign-in (DOR-5614)'
  - 'fix(auth): keep the line and import ratchets honest after the MCP key removal (DOR-5614)'
---

### Changed

- The old shared MCP key from before sign-in is gone. If an outside tool used it, make a personal key in Settings → Login & security → Programs (DOR-5614).
