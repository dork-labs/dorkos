---
covers:
  - "fix(server): a raise of a connection's group reply mode follows the connection-settings rule"
  - "fix(server): turning a connection's group channel on follows the connection-settings rule"
  - 'fix(server): connection settings are compared in the form the connection stores'
---

### Fixed

- Letting a chat connection answer more group messages, or turning one of its group channels on, now asks you to confirm it's you, as opening its direct messages does. An agent's request goes on your card. Answering fewer messages, or turning a channel off, still happens at once.
