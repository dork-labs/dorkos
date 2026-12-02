---
covers:
  - 'fix(shell-guard): the shell reader says whether it read each word exactly'
  - 'refactor(shell-guard): one verdict list, a shared conformance suite and a count-only dry run'
  - 'refactor(shell-guard): the dry run counts total refusals by why, form kinds, failures and list writes'
  - 'fix(shell-guard): the dry run reads the env as it is and skips install siblings in the agents folder'
---

### Fixed

- DorkOS now reads an agent's shell commands more the way the shell itself does before they run.
