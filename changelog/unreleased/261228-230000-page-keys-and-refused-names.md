---
covers:
  - "fix(publishing): an API key that can't change a page is told so at once"
  - "fix(publishing): the early refusal keeps the page caller check's answer"
---

### Fixed

- An API key that tries to publish, update or share a page is told right away that it can't. Before, on Ask, you got a request, and saying yes did nothing. Keys that may act can still ask to take a page down
- When you are signed in and a Blocked setting stops your own click, Activity names you instead of saying "Unidentified caller". With no login set up, it says "Someone on this computer"
