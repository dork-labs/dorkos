---
covers:
  - "feat(api): a chat's activity and limit history move onto the capability mount (DOR-4978)"
---

### Changed

- Two reads about one chat, what it sent other chats and how it got past its usage limits, now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses and the answers are the same.
- In the API document, `sessions.getChatMessages` is now `sessions.get_chat_activity` and `sessions.getLimitHistory` is now `sessions.get_limit_history`. A generated client needs regenerating.
