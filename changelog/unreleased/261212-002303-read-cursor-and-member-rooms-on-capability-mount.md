---
covers:
  - 'feat(api): two small reads move onto the capability mount (DOR-4978)'
---

### Changed

- Reading where you left off in a thread, and listing the rooms a team member is in, now go through the same door as DorkOS's other reads. The addresses, the answers and who may read them stay the same.
- In the API document, these two reads have new operation names: `readCursors.get` is now `read-cursors.get`, and `team.getRooms` is now `team.member_rooms`. A generated client needs regenerating.
