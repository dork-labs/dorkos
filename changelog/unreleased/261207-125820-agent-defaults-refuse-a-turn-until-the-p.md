---
covers:
  - 'fix(server): agent defaults refuse a turn until the permission gate loads'
  - "fix(t17c): the eval harness wires the computer's launch reads, and a doc comment names launchFacts (DOR-5233)"
---

### Fixed

- A chat that tries to start while DorkOS is still starting up is now refused instead of running without the agent's own Files & commands setting.
- The work queue now says "Waiting: the next chat starts when one running now finishes." when a chat is queued behind others.
