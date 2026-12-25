---
covers:
  - 'feat(runs): the seat rule and the send store for a direct send (DOR-5318)'
  - "feat(runs): the seat and send tables' migration, as space data on the side map (DOR-5318)"
  - "feat(sessions): a program's key holds its level and reach on every chat door (DOR-5325)"
  - 'feat(sessions): a key holds its own level and reach on every chat door (DOR-5325)'
  - "fix(sessions): hardening for a key's reach (DOR-5325)"
  - "fix(sessions): hardening for a key's reach, round two (DOR-5325)"
  - 'fix(sessions): a program key keeps its own work-claim doors (DOR-5325)'
  - "fix(sessions): hardening for a key's reach, round three (DOR-5325)"
  - "fix(sessions): hardening for a key's reach covers main's newest capability (DOR-5325)"
---

### Changed

- A program that uses one of your API keys now runs its chat messages at that key's own level, and DorkOS treats its words as coming from outside unless you turned on **Trust its words** for it. A caller with no key, once you have an owner account, runs at the lowest level, where every action past reading waits for you.
- Every key you already have keeps reaching all chats, so your scripts keep working. That includes keys made since the last update that had no setting yet. They join the notice that lists keys kept at all chats.
- To narrow a key, open Settings → Login & security → Programs, pick the key, and set **What it may read** to **Its own chats**. It then sees only the chats it started, and the chat list, the live updates and approvals stay yours alone.
