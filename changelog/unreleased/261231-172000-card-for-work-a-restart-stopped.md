---
covers:
  - 'feat(server): a wake ends with a card when its chat stays behind'
  - "feat(server): an approval's answer ends with a card when its chat stays"
  - 'feat(heartbeats): a beat after its agent moves runs in a new chat'
  - "feat(server): a schedule's run follows its agent to another computer"
  - 'feat(todos): a to-do runs where its agent moved to'
  - "feat(server): lost work's wake ends with a card when its chat stays"
  - 'fix(server): the card names your main computer'
  - "feat(server): lost work that can't be picked up ends with one card"
  - 'refactor(server): keep the run record index under its size limit'
  - "fix(server): a notice's words no longer depend on what loads first"
  - 'refactor(server): the lost-work wake is handed the chat key it needs'
  - 'refactor(server): a left-behind run asks the turn port for its words'
  - 'feat(server): one card a day for a spin-off whose parent chat stays behind'
  - 'feat(relay): one notice for each chat and sender when a chat stays behind'
  - "feat(server): save a chat's start and agent with its first turn elsewhere"
  - 'refactor(server): one check decides whether a first start keeps its agent'
  - 'fix(server): the cards for stopped work say what to do next'
  - 'fix(server): the newest run for a message is the last one made'
  - "feat(rooms): a room's next turn follows its agent to another computer"
  - 'feat(rooms): a side turn follows an agent to its new computer'
  - "feat(todos): a to-do's Direct chat follows an agent to its new computer"
  - 'feat(rooms): a seat whose agent moved changes no account where it was'
---

### Changed

- When a restart stops a chat's background work and DorkOS can't start the chat again, you get a card that says so.
