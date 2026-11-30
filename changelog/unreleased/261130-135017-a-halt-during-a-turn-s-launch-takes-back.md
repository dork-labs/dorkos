---
covers:
  - "fix(rooms): a halt during a turn's launch takes back a run its busy chat sent back in line (DOR-5555)"
  - 'fix(rooms): Stop that lands while a room turn is being placed starts no turn (DOR-5555)'
---

### Fixed

- Pressing Stop in a room just as an agent was starting its answer could let that answer start a moment later anyway. Stop now holds. (DOR-5555)
