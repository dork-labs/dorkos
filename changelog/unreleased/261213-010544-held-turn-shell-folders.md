---
covers:
  - 'fix(runtimes): harden held turns against changing code that runs without a click (DOR-5023)'
  - "fix(runtimes): keep the git reader's own helpers private (DOR-5023)"
---

### Security

- In a chat that read words from someone other than you, a Claude Code agent can no longer change a folder you linked for development, or your mini apps folder, from its shell. Its file editing tools were already blocked there. Each block now shows in Activity.
