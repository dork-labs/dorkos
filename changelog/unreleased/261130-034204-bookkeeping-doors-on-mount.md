---
covers:
  - "feat(api): clearing and cleaning up the package cache, asking about a held-back package again, checking a package's files and the default agent move onto the capability mount, keeping their Wi-Fi reach"
---

### Changed

- Clearing the package cache, cleaning it up, asking again about a package that was held back, checking an installed package's files and choosing the default agent all work as before, from Wi-Fi too, with the same answers and messages. They now go through the same door as DorkOS's other actions.
- An agent whose access was turned off is now refused on these five actions, with a clear refusal that its permissions block them. Before, it could still run them.
