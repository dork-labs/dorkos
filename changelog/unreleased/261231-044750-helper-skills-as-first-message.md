---
covers:
  - 'fix(chat): let a chat start with a skill that runs in a helper'
---

### Fixed

- Start a chat or a scheduled task with a skill that runs in a helper, even if it takes more than a minute. If DorkOS asks for your OK while it runs, the card shows in the chat. Some commands are still declined without a card.
