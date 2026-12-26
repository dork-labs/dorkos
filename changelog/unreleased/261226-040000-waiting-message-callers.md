---
covers:
  - 'fix(sessions): hardening for changes to a waiting message'
---

### Changed

- Only you can reword, move or remove a message waiting in a chat, or the chat's own agent when it isn't working under limits. An API key gets a `403` for this at any level, and sends a new message instead.
