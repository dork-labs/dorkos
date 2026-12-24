---
covers:
  - 'fix(codex): Full on Linux requires every folder above a hidden path to be held'
  - 'fix(codex): keep the Linux Full start refusal clear of the capacity census and knip'
  - 'fix(codex): a refused Linux Full start writes one audit row'
---

### Security

- On Linux, a Codex agent set to Full access now refuses to start when DorkOS can't be sure its protected files stay hidden. Choose Ask to keep working. Each refusal is also in the audit log, with its chat and agent.
