---
covers:
  - 'feat(mesh): one shape for an agent id, a hand-written one folded into a ULID (DOR-5604)'
  - 'fix(mesh): DOR-5604 review round 1, everything named by an agent id moves with it'
  - 'fix(mesh): DOR-5604 review round 2, a fold never widens an agent, even when a write fails'
  - 'fix(mesh): DOR-5604 review round 3, a held agent keeps what you set, and records write through the fold'
  - 'fix(mesh): DOR-5604 review round 4, an unusable install id is written afresh until an agent was folded from it'
---

### Changed

- An agent whose file names it by an id DorkOS didn't make now gets one DorkOS made, written into its file once. DorkOS changes the id, notes the old one, and adds a face only if the file had none. Everything else you wrote stays, and the agent's activity says why.
- Its chats, schedules, permissions, connections, sign-ins and browser profile move with it. Two kinds of approval ask once more: an approval an agent gave a schedule, and a browser grant DorkOS can't check. A connection your DorkOS Cloud account manages may show as pending until its next sync. If DorkOS can't move a record that keeps the agent's settings narrow, it keeps to what you set and its own file can't loosen it until the next start, and nothing in its file changes. A deny rule you wrote for its old name still applies.
- If the file DorkOS uses to tell agents apart goes missing or can't be read after an agent got a new id, DorkOS makes no new one: some agents and connections pause, and the Inbox names the file to restore. Before that, DorkOS just writes the file again (DOR-5604).
