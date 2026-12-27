---
covers:
  - "refactor(server): give a program's connector doors a caller bar of their own"
  - "feat(api): a program's reads of its connected apps, and the app catalog, move onto the capability mount"
  - 'refactor(server): only a capability that changes nothing may use the connector-program bar'
  - 'refactor(server): leave out a front-door subject nothing on this branch uses'
---

### Changed

- A script with an API key now finds what it can read about your connected apps in the same list as DorkOS's other actions: which accounts, actions and notifications an agent has, how the agent used them, and how a change the script asked for stands. The addresses are the same, and so is who may read them: only a script with a working key, never an agent.
