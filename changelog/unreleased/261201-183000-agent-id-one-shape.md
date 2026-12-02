---
covers:
  - 'feat(mesh): one shape for an agent id, a hand-written one folded into a ULID (DOR-5604)'
  - 'fix(mesh): DOR-5604 review round 1, everything named by an agent id moves with it'
  - 'fix(mesh): DOR-5604 review round 2, a fold never widens an agent, even when a write fails'
---

### Changed

- An agent whose file names it by an id DorkOS didn't make now gets one DorkOS made, written into its file once. DorkOS changes the id, notes the old one, and adds a face only if the file had none. Everything else you wrote stays, and the agent's activity says why.
- Its chats, schedules, permissions, connections, sign-ins and browser profile move with it. Two kinds of approval ask once more: an approval an agent gave a schedule, and a browser grant DorkOS can't check. A connection your DorkOS Cloud account manages may show as pending until its next sync. If DorkOS can't move a record that keeps the agent's settings narrow, the agent runs with narrower settings until the next start, and nothing in its file changes (DOR-5604).
