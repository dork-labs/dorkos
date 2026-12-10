---
covers:
  - 'feat(settings): a control for how many agent chats run at once on this computer (DOR-3441)'
---

### Added

- You can now choose how many agent chats run at once on your computer, from 1 to 64, with **Agent chats at once** in the Control Center and in Settings → Advanced → Tools. It counts spin-off chats and scheduled runs, not your own chats or room replies. Before, this number could only be changed from a terminal. Only you can change it; an agent can't. (DOR-3441)
- When a chat is waiting because every agent slot on your computer is busy, its status line now has a **Change limit** button that opens the Control Center. An agent that is told to wait now also hears where you can raise the limit. (DOR-3441)
