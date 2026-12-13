---
covers:
  - 'fix(runtimes): harden held Codex turns against changing code that runs without a click (DOR-5023)'
---

### Security

- In a chat that read words from someone other than you, a Codex agent can no longer change a folder you linked for development, or your mini apps folder, with its file edits or its shell. File edits DorkOS declines there show in Activity.
