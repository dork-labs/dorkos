---
covers:
  - 'fix(cli): a chosen DORKOS_PORT wins inside an agent turn'
  - "fix(cli): a chosen port that is the turn's dials the turn's exact address, and only real ports count"
---

### Fixed

- An agent that runs a `dorkos` command with `DORKOS_PORT` set now reaches that server. Before, it went back to the server that started its turn, and could wrongly say login was turned on. The agent's own token now goes only to its own server. When the CLI asks for an API key, it names the server that asked.
