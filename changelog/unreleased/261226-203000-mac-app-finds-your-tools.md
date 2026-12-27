---
covers:
  - 'fix(desktop): the Mac app keeps asking the login shell for its PATH until it answers'
---

### Fixed

- **The Mac app finds your tools after a restart.** If your Mac was still busy starting up, the app could give up on finding tools like `gh`, `node` and `npx`, and no chat could use them until you quit and reopened it. Now it keeps looking in the background, and new chats get your tools as soon as it finds them. If it still can't, it tells you and offers one button to try again. Until it knows whether you turned off usage data in your shell profile, it sends none.
