---
covers:
  - 'fix(auth): hardening for API keys, continued (DOR-5325)'
---

### Fixed

- Hardening for API keys. An app that connects to `/mcp` with no token can open only its own chats, the same as with the local token.
