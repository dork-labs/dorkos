---
covers:
  - "feat(sessions): a carry-over reads any proven runtime's history, and no move raises the mode (DOR-5552)"
  - 'feat(sessions): a started chat continues on another runtime as a new chat with a saved link and summary (DOR-5552)'
  - "feat(client): a started chat's runtime chip offers to continue on another runtime, and both chats show the link (DOR-5552)"
  - "fix(runs): a moved chat's seed goes back when its first message is cancelled before any turn (DOR-5552)"
  - 'feat(client): a started chat shows its runtime chip whenever another ready runtime could continue it (DOR-5552)'
  - "fix(sessions): a moved chat keeps the old chat's saved hold, written with its link (DOR-5552)"
  - 'fix(runs): a seed goes back on the link only for the run that took it (DOR-5552)'
  - 'refactor(sessions): the move reaches the runtime registry and settings writer through its ports (DOR-5552)'
---

### Added

- You can now move a chat that has already started to another runtime. Pick the runtime in the status line under the message box and confirm. DorkOS opens a new chat there with a summary of the old one, not its full history, and the summary goes along with your first message. The new chat says "Continued from" with a link back, and the old chat says "Continued on" with a link forward. The old chat stays open and still takes messages (DOR-5552).

### Changed

- A chat moved to another runtime never gets more permission than it had. If the other runtime has no permission level as safe as the chat's, that runtime is shown as unavailable instead (DOR-5552).
