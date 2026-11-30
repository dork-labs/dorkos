---
covers:
  - 'feat(chat): the chat box starts its turn through the turn port (DOR-5510)'
  - 'fix(chat): a refused message keeps its words in the box (DOR-5510)'
  - 'fix(chat): only a named steer or stage ends its run as landed; tests meet main (DOR-5510)'
---

### Changed

- An agent's message sent through the DorkOS API now keeps to the limit on running chats. When the computer is already running as many chats as it allows, the message waits for a free slot and then runs, where before it started anyway. A message from an agent to a paused agent also waits until that agent is resumed, where before it failed and had to be sent again. If DorkOS restarts while such a message waits, it is kept and runs once. Your own messages still go straight in, and a paused agent still tells you it is paused. One new limit: a single message can be at most 200,000 characters (a very long pasted log can pass that). A longer one is not sent; DorkOS says so, and your words stay in the box so you can shorten them. The same goes for any message DorkOS turns away: the box no longer empties. (DOR-5510)
