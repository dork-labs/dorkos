---
covers:
  - 'feat(tasks): an agent hears when its schedule keeps being refused a tool'
---

### Added

- When a schedule keeps being refused a tool, the agent that owns it now hears about it once and can fix it. If only you can fix it, you get one notice that says what to do

### Changed

- A schedule refused a tool just once no longer sends you a notice, unless it won't run again within about a day. It still shows as Needs attention
