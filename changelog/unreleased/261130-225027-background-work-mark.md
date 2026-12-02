---
covers:
  - "feat(chat): mark chats still working in the background, and stop a stopped reply's leftovers at once (DOR-3844)"
---

### Added

- A chat whose reply ended but whose background jobs still run now says "Working in the background", with how many, in the chat list (DOR-3844)
- When a Stop leaves several commands running, "Stop these too" stops them all at once (DOR-3844)
