---
covers:
  - "feat(connectors): a connected app's event keeps its nested fields, as content version 2"
  - 'fix(connectors): auth marks a secret only as a whole word, so author fields stay'
  - 'fix(connectors): an oauth key is a secret too, dropped with its subtree'
---

### Changed

- When a connected app sends your agent an event, the agent now sees its details too, such as a pull request's title and state, not just the event's headline.
