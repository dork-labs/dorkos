---
covers:
  - "fix(canvas): an agent's HTML page shows on a room canvas, and a page that blocks embedding is refused up front (DOR-5748, DOR-5749)"
  - 'fix(canvas): list the new files in the network and HTML censuses, and drop an unused export (DOR-5748, DOR-5749)'
---

### Fixed

- When an agent puts one of its HTML pages on a room's canvas, everyone in the room now sees the page, not "Couldn't load this preview".
- When an agent tries to show a web page whose site doesn't allow it inside other apps, it's told so right away, with what to do instead, so nobody is left looking at a blank tab.
