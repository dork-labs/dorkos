---
covers:
  - 'fix(chat-messages): a spin-off waiting on several cards tells its parent once (DOR-5677)'
---

### Fixed

- When a chat your agent started needs you to answer several cards, the chat that started it now hears about it once, not once per card. If you answer and a new card then waits two minutes, it hears again (DOR-5677)
