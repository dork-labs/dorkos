---
covers:
  - 'fix(api): answers that carry a token are never cached, and 15 hand routes are listed as staying'
---

### Changed

- Showing or replacing the local MCP token, and getting the one-time token for a reset, now tell browsers and proxies never to keep a copy of the answer (`Cache-Control: no-store`).
