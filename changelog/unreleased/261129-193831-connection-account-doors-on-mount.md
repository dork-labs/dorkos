---
covers:
  - 'feat(api): the list of connected accounts, one account, disconnecting, pausing and previewing who may use an account move onto the capability mount'
---

### Changed

- Your list of connected accounts, one account's details, disconnecting an account, pausing one, and previewing which agents may use an account all work as before, with the same answers and messages. They now run the one owner check every other connections action runs.
- These five can also be called by their action name through the API's general "run an action" address. Only you can use them there too; an agent or a program is still refused.
- Disconnecting, pausing and previewing now add a line to the activity log.
