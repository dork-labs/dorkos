---
covers:
  - 'feat(approvals): a card can keep why it asks when outside text caused it'
  - 'feat(approvals): work out why a card asks when it is raised, and give names only to the person'
  - 'feat(approvals): every card outside text caused says why, in one line'
  - 'refactor(approvals): keep why a card asks beside the marks it reads'
  - 'fix(approvals): never call an unproven sender somebody outside, and a check that breaks keeps the card'
  - "feat(approvals): the designer's words for why a card asks, with the agent's own name"
---

### Added

- When an agent asks you first because it read something from outside your team, the card now says what it read, such as "Asking because Scout read your Linear account." If DorkOS can't tell what the agent read, the card says that instead. Only you see the names; other agents see just the kind of place.
