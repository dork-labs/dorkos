---
covers:
  - 'fix(rooms): Stop takes back a room turn handed over but not started yet (DOR-5555)'
  - 'fix(rooms): Stop before the room runner hands a turn over hands nothing over (DOR-5555)'
---

### Fixed

- When you press Stop in a room, the agent now stops. Before, if you pressed Stop just as the agent was getting ready to answer, it could still start its answer a moment later in its own chat and do that work. The room stayed quiet, so you might not have noticed. (DOR-5555)
