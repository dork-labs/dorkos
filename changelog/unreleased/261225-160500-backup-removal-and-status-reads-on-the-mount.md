---
covers:
  - "feat(api): removing a backup, a card's full list, the account link and the tunnel status move onto the capability mount"
---

### Changed

- Removing an older backup, reading a Marketplace card's full list, and seeing where your DorkOS account link and your own tunnel stand now go through the same door as DorkOS's other actions. Nothing changes for you: the addresses, who may use them and every answer are the same.
- In the API document, three operation names change: `config.deleteBackups` is now `config.remove_backup`, `approvals.getFullDetail` is `approvals.get_full_detail`, and `tunnel.getStatus` is `tunnel.get_status`. A generated client needs regenerating.
