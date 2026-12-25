---
covers:
  - 'fix(profile): keep every quick change to who can message an agent (DOR-5314)'
---

### Fixed

- Quick changes to **Who can message this agent directly** no longer undo each other. If you tick two agents one right after the other, both are saved. If a change can't be saved, the screen goes back to what is really set. (DOR-5314)
- **Who can message this agent directly** no longer disappears while it loads or when it can't load. If it can't load, it says so and offers **Try again**. (DOR-5314)
