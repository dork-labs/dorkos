---
covers:
  - "feat(extensions): mini apps declare and receive a connection's events, API and isolation half (DOR-5311, O5)"
  - "feat(connectors): route a connection's events to a mini app, server half (DOR-5311, O5)"
  - 'refactor(extensions): removal owns the app event routes port, so it never imports connectors (DOR-5311)'
  - "fix(connectors): routed subscriptions keep their own row, can't lose their route, and are checked at delivery (DOR-5311)"
  - 'fix(connectors): audit every routed subscription move, and end routes when their approval lapses (DOR-5311)'
  - 'feat(extensions): the approval card lists the connection events a mini app accepts (DOR-5311)'
  - "feat(connectors): Settings lists a mini app's notifications under its name (DOR-5311)"
  - 'feat(extensions): name connection events wherever wakes are named (DOR-5311)'
  - "feat(connectors): Settings learns which mini apps may receive a connection's events (DOR-5311)"
  - "feat(connections): Settings can send a connection's updates to a mini app (DOR-5311)"
  - 'fix(connectors): harden mini app subscribe checks and names (DOR-5311)'
  - 'fix(connectors): harden the program notification list (DOR-5311)'
  - 'fix(connectors): harden the audit trail for ended mini app routes (DOR-5311)'
  - 'fix(connections): harden mini app event delivery (DOR-5311)'
  - 'feat(extensions): a rebuilt mini app asks a person again before it reads a connection, in plain words (DOR-5171)'
---

### Added

- You can send a connected service's updates to a mini app instead of a chat, in that connection's notifications in Settings. The mini app gets only the updates it asked for, and only while you allow it to read that service.
- When you approve a mini app, its card now lists the updates it can receive from each connected service, in plain words. If a new version asks for more, the card says which ones are new.
- In a connection's notifications, one that goes to a mini app is listed under that mini app's name.

### Changed

- A mini app's updates stop when you take back its access, remove it, or approve a changed copy. Approving it again doesn't restart them; send them to it again in Settings. Each start and stop is in the audit log.
