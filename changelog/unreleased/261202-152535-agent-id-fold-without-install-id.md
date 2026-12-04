---
covers:
  - "fix(mesh): an agent's records still bind it on a start with no install id"
---

### Fixed

- An agent that got a new id keeps every limit you set, its pending check and its Relay deny rules, even when the file DorkOS uses to tell agents apart is missing or replaced on a later start. DorkOS no longer makes that file again once agents depend on it. The Inbox notice says what is paused and where the file goes. (DOR-5632)
- If two records claim the same agent's id, both agents keep only default settings until someone helps, any limit you set under the old id still applies to both, and the Inbox lists both agents' folders. (DOR-5632)
