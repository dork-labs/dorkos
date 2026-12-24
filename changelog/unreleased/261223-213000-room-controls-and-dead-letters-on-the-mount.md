---
covers:
  - "feat(api): a person's room controls and removing dead letters move onto the mount, each with an audit row (DOR-4978)"
  - "refactor(server): the room controls' audit writer comes from boot, as Relay's does (DOR-4978)"
  - 'test(http): Security signs the network-reach census at 152 rows (DOR-4978)'
  - 'test(server): the computer record census holds the computers writes to the owner bar too (DOR-4978)'
  - 'fix(server): the fold-sec lane passes on main: census tables, audit-row pins and the split conformance samples (DOR-4978)'
  - "fix(api): the room reads on the mount are classed for outside words, and the catalog serializes a canvas widget's definition (DOR-4978)"
  - 'fix(client): the app calls the room reads by their capability ids (DOR-4978)'
  - 'fix(api): the worktree diff stays a hand route; the room reads join the pin census, the carried-over snapshot and the test mounts (DOR-4978)'
---

### Changed

- Stopping a room, stopping one agent in it, asking for a room to be answered first and removing someone from a room now go through the same door as DorkOS's other actions. Who may do them is the same, and each one is now written to the activity record, even when it was refused.
- Clearing a group of Relay's undelivered messages is now for the owner only, and each clear is written to the activity record with how many were removed.
- In the API document, `rooms.createHalt` is now `rooms.halt_agent`, `rooms.createHoldsPromote` is now `rooms.promote_hold`, `rooms.deleteMembers` is now `rooms.remove_member` and `relay.deleteDeadLetters` is now `relay.remove_dead_letters`. A generated client needs regenerating.
