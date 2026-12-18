---
covers:
  - 'fix(connectors): a pending approval still matches its exact call in a later turn (DOR-5727)'
---

### Fixed

- An agent that asks to use a connected app, then tries again in a later turn while you have not answered, now gets "still waiting" instead of a wrong "different action" refusal and a second card. If the retry is not the same call, the reply now says what differs.
