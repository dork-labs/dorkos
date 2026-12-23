---
covers:
  - "feat(api): a capability can take the room routes' own caller; a room's files status and a seat's move options move onto the mount (DOR-4978)"
  - "feat(api): a capability can answer its hand route's own refusals; the room reads move onto the mount (DOR-4978)"
  - 'refactor(api): the registry composes the room tools and reads as one list (DOR-4978)'
---

### Changed

- Checking where a room's files stand, and listing where an agent in a room could move, now go through the same door as DorkOS's other actions. Nothing changes for you: who may ask, the addresses and the answers are the same.
- In the API document, `rooms.getRepoStatus` is now `rooms.repo_status`, and its answer is described in full. A generated client needs regenerating.
