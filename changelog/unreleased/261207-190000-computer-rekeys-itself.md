---
covers:
  - 'feat(server): a linked computer re-keys with its hub on its own after a sign-out'
  - 'fix(server): list the re-key client in the network census'
  - "fix(server): a hub's limiters key on the client its platform saw, never a forwarded header"
---

### Added

- After your DorkOS in the cloud signs everyone out, a computer you linked before the problem began gets a new key on its own, using the key it proved it holds when you linked it. A computer linked after that, or every computer when the start isn't known, needs you to link it again
