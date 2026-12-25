---
covers:
  - 'feat(api): testing, adding and saving a chat connection, and confirming its settings, move onto the capability mount'
  - "refactor(relay): an in-process chat connection write is refused in the write's own words"
  - 'refactor(api): closed lists for how a capability answers and what it learns of its caller'
---

### Changed

- Testing, adding and saving a chat connection, and confirming the settings a paused one may send, now go through the same door as DorkOS's other actions. Each still waits for "Confirm it's you" exactly when it did before, and an agent's change that lets someone in to a saved connection still goes on a card for you.
