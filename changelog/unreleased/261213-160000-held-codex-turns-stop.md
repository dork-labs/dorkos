---
covers:
  - 'fix(runtimes): stop a Codex turn when a hold lands, and decline its sandbox escapes (DOR-5023)'
  - 'fix(runtimes): import recordAudit again after main moved tool rows to writeToolCallRow (DOR-5023)'
---

### Security

- If a Codex agent reads words from someone other than you partway through a reply, DorkOS stops that reply and its background commands. The next one starts with the folders you linked for development and your mini apps folder read-only. In such a chat, Codex's requests to run outside its sandbox are declined. Each of these shows in Activity.
