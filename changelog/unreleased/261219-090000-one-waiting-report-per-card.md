---
covers:
  - 'fix(chat-messages): a spin-off waiting on one card reports it once (DOR-5728)'
---

### Fixed

- A spin-off chat waiting on one approval card now tells the chat that started it once, not every time it asks again. A new card still sends a new report. If that report can't be sent, the next check sends it.
