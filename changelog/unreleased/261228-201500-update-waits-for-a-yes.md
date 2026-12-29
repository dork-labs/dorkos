---
covers:
  - 'fix(cli): package installs and updates that wait for a person say so and how to finish'
---

### Fixed

- When an agent or a script's API key runs `dorkos marketplace update --apply` and it needs your yes first, the command says nothing was updated yet, where to answer, and the line to run again once you have. That line may use a new option, `--permission <token>`.
