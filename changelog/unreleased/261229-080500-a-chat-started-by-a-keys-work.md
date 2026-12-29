---
covers:
  - "feat(auth): a new chat or agent send from an API key's turn runs within the key's limit"
---

### Changed

- When an agent starts a new chat while it works for an API key, that chat runs within the key's level, and so does work it hands over with `agent_send`
