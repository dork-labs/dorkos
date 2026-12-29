---
covers:
  - "feat(auth): a chat on another computer keeps an API key's limit until its next turn"
---

### Changed

- When an API key's turn runs on another computer, DorkOS keeps that key's level on the chat, and uses it when it carries the chat on by itself. The next message from you or an agent starts free of it
