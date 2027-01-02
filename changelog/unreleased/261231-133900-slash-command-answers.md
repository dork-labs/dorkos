---
covers:
  - 'fix(chat): show a slash command’s answer and end its turn as a success'
  - 'refactor(chat): check for an empty reply in one place'
---

### Fixed

- Show the answer of a slash command such as `/cost`, or of a skill that runs in a helper, and end the turn without a false error
