---
covers:
  - 'fix(accounts): a newly confirmed Claude account starts kept out of automatic moves, and an excluded folder stays excluded through a link (DOR-3418)'
---

### Changed

- When you confirm a new Claude account, agents aren't moved to it on their own until you turn on "Move agents here automatically" for it in Settings → Runtimes (DOR-3418).

### Security

- A Claude folder you told DorkOS never to use stays off limits when it is reached through a link to it, and DorkOS no longer checks its sign-in in the background (DOR-3418).
