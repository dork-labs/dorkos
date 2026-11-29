---
covers:
  - 'feat(api): the list of connected accounts, one account, disconnecting, pausing and previewing who may use an account move onto the capability mount'
  - 'fix(api): the account doors stop when the client goes away; previewing grants stays a hand route'
---

### Changed

- Your list of connected accounts, one account's details, disconnecting an account and pausing one all work as before, with the same answers and messages. They now run the one owner check every other connections action runs.
- These four can also be called by their action name through the API's general "run an action" address. Only you can use them there too; an agent or a program is still refused.
- Disconnecting and pausing now add a line to the activity log.
