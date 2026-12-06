---
covers:
  - "fix(runtimes): agents no longer see the computer's hostname (DOR-5654)"
---

### Security

- Agents no longer see your computer's name. It often holds a person's name, and it went to the model with every message. Agents still know which kind of computer they run on. This applies to new chats; earlier chats keep what they were already sent (DOR-5654).
