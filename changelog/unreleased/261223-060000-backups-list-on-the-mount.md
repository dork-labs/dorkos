---
covers:
  - 'feat(api): a capability can require a person at this computer in its own words; the backups list moves onto the mount (DOR-4978)'
  - "fix(client): the backups list reads the mount's answer as its own shape (DOR-4978)"
  - "feat(server): a capability's DELETE can read a JSON body (DOR-4978)"
  - "fix(api): the backups list's description uses house words, and spending writes are classed for agents' reads (DOR-4978)"
  - "fix(server): keep the capability barrel out of the computer side's closure (DOR-4978)"
---

### Changed

- The list in Settings → Backups now goes through the same door as DorkOS's other actions. Nothing changes for you: who may see it, the address and the answers are the same.
- In the API document, `config.listBackups` is now `config.list_backups`. A generated client needs regenerating.
