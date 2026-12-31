---
covers:
  - 'fix(connectors): a Linear write back asks no more at a looser Outside text setting'
---

### Fixed

- With "Let agents write back without asking" on, an agent that read only one Linear account can now update that account without a card when Outside text is set to Flag only or Don't ask. Before, only Ask first skipped the card. Cards can still show, for example if the agent has several chats.
