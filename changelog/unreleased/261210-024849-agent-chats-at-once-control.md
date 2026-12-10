---
covers:
  - 'feat(settings): a control for how many agent chats run at once on this computer (DOR-3441)'
  - "fix(settings): offer the agent-chat limit only on the full computer's wait, and focus it (DOR-3441)"
  - 'fix(runs): name the agent-chat limit only when it is what holds the run (DOR-3441)'
---

### Added

- You can now choose how many agent chats run at once on your computer, from 1 to 64, with **Agent chats at once** in the Control Center and in Settings → Advanced → Tools. It counts spin-off chats and scheduled runs, not your own chats or room replies. Before, this number could only be changed from a terminal. Only you can change it; an agent can't. (DOR-3441)
- When a chat is waiting because this limit is full, its status line now has a **Change limit** button that opens the Control Center at **Agent chats at once**. When an agent's message to another chat has to wait for the same reason, the agent is now told where you can raise the limit. (DOR-3441)
