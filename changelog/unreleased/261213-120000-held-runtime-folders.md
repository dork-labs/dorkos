---
covers:
  - 'fix(runtimes): harden held turns on the DorkOS runtime against changing code that runs without a click (DOR-5023)'
---

### Security

- In a chat that read words from someone other than you, an agent on the DorkOS runtime can no longer change a folder you linked for development, or your mini apps folder, with its file editing tools or its shell. Each block shows in Activity.
