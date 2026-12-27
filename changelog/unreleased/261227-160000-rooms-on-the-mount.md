---
covers:
  - 'feat(api): rooms, their members and their messages move onto the capability mount'
  - "refactor(api): a person's own call may leave no audit row where it is listed"
  - 'refactor(api): a guarded chat route matches no body to its path'
  - 'refactor(api): the API document names every status a capability declares'
  - 'refactor(api): a step-up hold may name the owner the server resolved'
  - 'refactor(api): a mounted write may refuse a query field it does not read'
  - 'refactor(api): a body taken as one field is described as the body itself'
  - 'refactor(api): what a capability opens may end with its sign-in or its key'
  - 'feat(api): a mounted action can learn whether a sign-in was asked for'
---

### Changed

- Opening a room, changing it, adding and moving members, posting, replying and reacting now go through the same door as DorkOS's other actions.
