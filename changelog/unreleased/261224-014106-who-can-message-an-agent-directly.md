---
covers:
  - 'feat(agents): each agent says who may send to it directly (DOR-5314)'
  - "feat(agents): the send policy's migration, and a program key never reads or sets it (DOR-5314)"
  - 'fix(agents): a send-policy change is made at the computer, and the carried-over census counts the policy doors (DOR-5314)'
---

### Added

- Each agent's permissions now have **Who can message this agent directly**. You choose which of your programs and which other agents can message it, and whether outside peers can. By default only you and your programs can. Nothing sends direct messages yet; this setting is ready for when it does. (DOR-5314)
