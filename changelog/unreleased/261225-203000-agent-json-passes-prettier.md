---
covers:
  - 'fix(agents): write agent.json the way prettier writes it (DOR-3025)'
---

### Fixed

- An agent's `.dork/agent.json` now passes a Prettier check with Prettier's default settings, so an agent with capabilities listed no longer fails it in your repo. A file an older version wrote is tidied the next time the agent is saved.
