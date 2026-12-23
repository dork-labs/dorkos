---
covers:
  - 'feat(rooms): re-apply the marked room post hold from #5995 (fewer asks)'
  - 'feat(rooms): a post into a room with people outside the team asks first after outside words (fewer asks)'
  - "fix(heartbeats): a marked beat's room raise to a room with outsiders goes to its next report (fewer asks)"
  - "fix(heartbeats): a marked beat's room raise to a room with outsiders is left out, not moved (fewer asks)"
  - 'fix(heartbeats): a left-out room raise is recorded once end_beat is accepted, and not counted (fewer asks)'
  - 'fix(heartbeats): a beat with no chat to read its mark from counts as marked (fewer asks)'
  - "fix(rooms): a community room turn's reply into its own room posts without a card (fewer asks)"
  - 'fix(rooms): a moved room seat keeps what its old chat read, and a stand-in records its reply once posted (fewer asks)'
  - 'fix(rooms): a read the Outside text switch lets through keeps a same-room reply carded, and the packaged proof runs for the room post hold (fewer asks)'
  - "fix(rooms): a community room seat that took only its room's words still replies there after a restart (fewer asks)"
  - 'fix(rooms): a same-room reply that attaches a file not its own still asks, and is recorded only once it posts (fewer asks)'
  - "fix(rooms): a community seat's own earlier reply does not stop its next one posting (fewer asks)"
  - 'fix(rooms): the saved only-this-room record reads as final when it cannot be read, with tests for how it narrows (fewer asks)'
  - "fix(rooms): only a same-room reply the seat chat itself posted counts as its room's words next turn (fewer asks)"
  - "fix(rooms): the same-room reply rule's yes belongs to the one post call it was given to (fewer asks)"
---

### Changed

- When an agent has read words from outside your team in a turn, the agent's posts from that turn into a room with anyone outside the team in it (a guest, a Telegram or Slack bridge, or a shared space) now ask you first. If nobody can answer, the post is refused. One exception: when the only outside words the agent took were posted in that same room, such as a community member asking it a question there, its reply into that room posts without asking, and the Activity page shows why. An agent checking in after reading outside words leaves out a message like that, and the Activity page shows it. Rooms where everyone is your team work as before.
