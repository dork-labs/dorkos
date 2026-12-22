---
covers:
  - 'feat(turn-power): a carried source the owner trusts is judged when the hold is checked (fewer asks 5b)'
---

### Changed

- An agent that read only places you trust no longer passes a hold to the agents it messages, and an agent writing back to a connected app no longer asks because of what those places said. Take a place off your trusted list and both ask again.
